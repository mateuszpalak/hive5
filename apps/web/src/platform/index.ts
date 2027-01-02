import { findInviteToken, isOpenableExternalUrl, SETUP_TOKEN_PREFIX } from '@hive/contracts';
import type { UnlistenFn } from '@tauri-apps/api/event';
import type { AppUpdateMethod, HostMetrics_Serialize, SecureKey } from './bindings';
import { getLocale, subscribeLocale, type Locale } from '@/lib/i18n';
import { desktopCommands, run } from './commands';
import { GUIDE_OPEN_IN_APP_EVENT, PlatformCompanion } from './companion';
import { PlatformCore } from './core';
import { PlatformLocalServer } from './local-server';
import { PlatformVps } from './vps';
import { installMacWindowChrome, isMacUserAgent } from './macos';
import { platformMessages } from './messages';

export { PlatformCore, runnerStateLabel } from './core';
export { COMPANION_SIZES, PlatformCompanion, companionWindow, guideChatWindow } from './companion';
export type { CompanionLook, CompanionSettings, CompanionSize, CompanionWindow } from './companion';
export { LOCAL_SERVER_PROGRESS_EVENT, LOCAL_SERVER_UNAVAILABLE, PlatformLocalServer, localServerProgressSchema, localServerSetupTokenSchema, nativeLocalServerStatusSchema } from './local-server';
export type { LocalServerProgress, LocalServerState, LocalServerStatus, LocalServerStep, NativeLocalServerStatus } from './local-server';
export {
  PlatformVps,
  VPS_ERROR_CODES,
  VPS_INSTALL_EVENT,
  VPS_INSTALL_STEPS,
  tailscaleStatusSchema,
  vpsErrorCode,
  vpsErrorCodeSchema,
  vpsHostKeySchema,
  setupTokenDirSchema,
  sshSetupTokenSchema,
  vpsHostSchema,
  vpsInstallArgsSchema,
  vpsInstallEventSchema,
  vpsInstallResultSchema,
  vpsLoginCheckSchema,
  vpsProbeSchema,
  vpsServerInstallArgsSchema,
  vpsServerInstallResultSchema,
} from './vps';
export type {
  TailscalePeer,
  TailscaleStatus,
  VpsErrorCode,
  VpsHostKey,
  VpsInstallArgs,
  VpsInstallEvent,
  VpsInstallResult,
  VpsInstallStep,
  VpsLoginCheck,
  VpsProbe,
  VpsServerInstallArgs,
  VpsServerInstallResult,
} from './vps';
export { CoreUnavailableError, PlatformCommandError, commandErrorMessage } from './commands';
export type { CommandError, CommandErrorKind } from './commands';
export type {
  ApprovalDecision,
  AttachMode,
  CoreAttachment,
  CoreInfo,
  CoreScreen,
  CoreSettings,
  LocalClaudeStatus,
  LocalCoreSession,
  LocalDeviceInfo,
  LocalHerdrProbe,
  LocalHerdrStatus,
  RepoCloneSignal,
  RunnerConfigureInput,
  TerminalOutput,
} from './core';

export type PlatformKind = 'web' | 'desktop' | 'mobile';
export type WindowRole = 'main' | 'guide-chat';
export const GUIDE_CHAT_WINDOW = 'guide-chat';

export const DEFAULT_SERVER_URL = ((import.meta.env['VITE_HIVE_DEFAULT_SERVER_URL'] as string | undefined) ?? '').trim();

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauri(): boolean {
  return typeof window !== 'undefined' && window.__TAURI_INTERNALS__ !== undefined;
}

type TauriWindowMeta = { __TAURI_INTERNALS__?: { metadata?: { currentWindow?: { label?: string } } } };

export function windowRoleOf(label: string | undefined): WindowRole {
  return label === GUIDE_CHAT_WINDOW ? 'guide-chat' : 'main';
}

function detectWindowRole(): WindowRole {
  if (typeof window === 'undefined') return 'main';
  return windowRoleOf((window as TauriWindowMeta).__TAURI_INTERNALS__?.metadata?.currentWindow?.label);
}

function detectKind(): PlatformKind {
  if (!isTauri()) return 'web';
  const platform = (import.meta.env['TAURI_ENV_PLATFORM'] as string | undefined) ?? '';
  if (platform === 'android' || platform === 'ios' || /Android|iPhone|iPad/i.test(navigator.userAgent)) return 'mobile';
  return 'desktop';
}

const STORE_FILE = 'hive.json';
const TOKEN_KEY = 'session.token' satisfies SecureKey;
const OPEN_SETTINGS_EVENT = 'menu://settings';
const PENDING_LOGIN_KEY = 'auth.pending';
const PENDING_LOGIN_TTL_MS = 15 * 60_000;
const NOTIFICATION_CLICK_WINDOW_MS = 2 * 60_000;

type StoreLike = { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void>; delete(key: string): Promise<boolean>; save(): Promise<void> };
let storePromise: Promise<StoreLike> | null = null;
function nativeStore(): Promise<StoreLike> {
  storePromise ??= import('@tauri-apps/plugin-store').then(({ load }) => load(STORE_FILE, { defaults: {}, autoSave: 200 }) as Promise<StoreLike>);
  return storePromise;
}

const native = desktopCommands;

export function followAppLocale(send: (locale: Locale) => Promise<unknown>): () => void {
  let sent: Locale | null = null;
  const push = () => {
    const locale = getLocale();
    if (locale === sent) return;
    sent = locale;
    send(locale).catch(() => {
      if (sent === locale) sent = null;
    });
  };
  push();
  return subscribeLocale(push);
}

export function normalizeServerUrl(input: string): string {
  let v = input.trim();
  if (!v) return '';
  if (!/^https?:\/\//i.test(v)) v = `https://${v}`;
  const url = new URL(v);
  return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
}

export interface NotifyOptions {
  title: string;
  body?: string;
  link?: string;
  silent?: boolean;
}

export type AuthCallback = { code: string } | { error: string };

export function parseAuthUrl(raw: string): AuthCallback | null {
  try {
    const url = new URL(raw);
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    if (code) return { code };
    if (error) return { error };
  } catch {}
  return null;
}

export interface JoinLink {
  serverUrl: string;
  inviteToken: string | null;
}

export function parseJoinUrl(raw: string): JoinLink | null {
  if (!raw.startsWith('hive5://join')) return null;
  try {
    const url = new URL(raw);
    const server = url.searchParams.get('server');
    if (!server) return null;
    const serverUrl = normalizeServerUrl(server);
    return /^https?:\/\//.test(serverUrl) ? { serverUrl, inviteToken: findInviteToken(url.hash) } : null;
  } catch {
    return null;
  }
}

export interface SetupLink {
  serverUrl: string;
  token: string;
}

export function parseSetupUrl(raw: string): SetupLink | null {
  if (!raw.startsWith('hive5://setup')) return null;
  try {
    const url = new URL(raw);
    const server = url.searchParams.get('server');
    const token = new URLSearchParams(url.hash.slice(1)).get('token')?.trim();
    if (!server || !token || !token.startsWith(SETUP_TOKEN_PREFIX) || token.length <= SETUP_TOKEN_PREFIX.length || /\s/.test(token)) return null;
    const serverUrl = normalizeServerUrl(server);
    return /^https?:\/\//.test(serverUrl) ? { serverUrl, token } : null;
  } catch {
    return null;
  }
}

const LAUNCH_SETUP_LINK_SEEN = 'hive5.launchSetupLinkSeen';

function markLaunchSetupLinkSeen(): boolean {
  try {
    if (sessionStorage.getItem(LAUNCH_SETUP_LINK_SEEN)) return false;
    sessionStorage.setItem(LAUNCH_SETUP_LINK_SEEN, '1');
  } catch {}
  return true;
}

export interface LocalDeviceBinding {
  serverUrl: string;
  deviceId: string;
  name: string;
}

const DEVICE_KEY = 'runner.device';

export type HostMetrics = { [K in keyof HostMetrics_Serialize]: K extends 'battery' ? HostMetrics_Serialize[K] : NonNullable<HostMetrics_Serialize[K]> };

export function normalizeHostMetrics(m: HostMetrics_Serialize): HostMetrics {
  return { cpuPercent: m.cpuPercent ?? 0, cpuCount: m.cpuCount, memoryUsed: m.memoryUsed ?? 0, memoryTotal: m.memoryTotal ?? 0, battery: m.battery };
}

function originOf(serverUrl: string | null): string | null {
  return serverUrl ? new URL(serverUrl).origin : null;
}

class Platform {
  readonly kind: PlatformKind = detectKind();
  readonly windowRole: WindowRole = detectWindowRole();
  readonly core = new PlatformCore(this.kind === 'desktop');
  readonly localServer = new PlatformLocalServer(this.kind === 'desktop');
  readonly vps = new PlatformVps(this.kind === 'desktop');
  readonly companion = new PlatformCompanion(this.kind === 'desktop');
  #updateMethod: AppUpdateMethod = 'inApp';
  #serverUrl: string | null = null;
  #token: string | null = null;
  #ready: Promise<void> | null = null;
  #notifyGranted: boolean | null = null;
  #lastNative: { link: string; at: number } | null = null;
  #focusHookInstalled = false;
  #authHandler: ((url: string) => void) | null = null;
  readonly #lateAuth = new Set<(cb: AuthCallback) => void>();
  readonly #joinListeners = new Set<(link: JoinLink) => void>();
  #joinQueue: JoinLink | null = null;
  readonly #setupListeners = new Set<(link: SetupLink) => void>();
  #setupQueue: SetupLink | null = null;
  #lateAuthQueue: AuthCallback[] = [];

  get isNative(): boolean {
    return this.kind !== 'web';
  }

  get updateMethod(): AppUpdateMethod {
    return this.#updateMethod;
  }

  init(): Promise<void> {
    this.#ready ??= (async () => {
      if (!this.isNative) return;
      const main = this.windowRole === 'main';
      if (main && this.kind === 'desktop' && isMacUserAgent()) installMacWindowChrome();
      if (main && this.kind === 'desktop') followAppLocale(async (locale) => run((await native()).setLocale(locale)));
      if (this.kind === 'desktop') this.#updateMethod = await this.#readUpdateMethod();
      const store = await nativeStore();
      this.#serverUrl = (await store.get<string>('serverUrl')) ?? null;
      this.#token = await this.#secureGet();
      if (main) await this.#watchDeepLinks();
      if (main && this.kind === 'desktop') await this.#watchGuideLinks();
    })();
    return this.#ready;
  }

  async #readUpdateMethod(): Promise<AppUpdateMethod> {
    try {
      return await run((await native()).appUpdateMethod());
    } catch {
      return 'inApp';
    }
  }

  async #watchGuideLinks(): Promise<void> {
    try {
      const { listen } = await import('@tauri-apps/api/event');
      await listen<string>(GUIDE_OPEN_IN_APP_EVENT, (e) => navigateInApp(e.payload));
    } catch {}
  }

  async #watchDeepLinks(): Promise<void> {
    try {
      const dl = await import('@tauri-apps/plugin-deep-link');
      const route = (raw: string, atLaunch = false) => {
        const setup = parseSetupUrl(raw);
        if (setup) {
          if (atLaunch && !markLaunchSetupLinkSeen()) return;
          if (this.#setupListeners.size) for (const l of this.#setupListeners) l(setup);
          else this.#setupQueue = setup;
          return;
        }
        if (raw.startsWith('hive5://setup')) return;
        const join = parseJoinUrl(raw);
        if (join) {
          if (this.#joinListeners.size) for (const l of this.#joinListeners) l(join);
          else this.#joinQueue = join;
          return;
        }
        if (this.#authHandler) return this.#authHandler(raw);
        const cb = parseAuthUrl(raw);
        if (!cb || !raw.startsWith('hive5://auth')) return;
        if (this.#lateAuth.size) for (const l of this.#lateAuth) l(cb);
        else this.#lateAuthQueue.push(cb);
      };
      await dl.onOpenUrl((urls) => urls.forEach((raw) => route(raw)));
      const initial = await dl.getCurrent().catch(() => null);
      for (const raw of initial ?? []) route(raw, true);
    } catch {}
  }

  onLateAuthCallback(listener: (cb: AuthCallback) => void): () => void {
    this.#lateAuth.add(listener);
    const queued = this.#lateAuthQueue;
    this.#lateAuthQueue = [];
    for (const cb of queued) listener(cb);
    return () => this.#lateAuth.delete(listener);
  }

  onOpenSettings(listener: () => void): () => void {
    if (!this.isNative) return () => {};
    const listening = import('@tauri-apps/api/event').then(({ listen }) => listen(OPEN_SETTINGS_EVENT, listener)).catch(() => null);
    return () => void listening.then((stop) => stop?.());
  }

  onJoinLink(listener: (link: JoinLink) => void): () => void {
    this.#joinListeners.add(listener);
    if (this.#joinQueue) {
      listener(this.#joinQueue);
      this.#joinQueue = null;
    }
    return () => this.#joinListeners.delete(listener);
  }

  onSetupLink(listener: (link: SetupLink) => void): () => void {
    this.#setupListeners.add(listener);
    if (this.#setupQueue) {
      const queued = this.#setupQueue;
      this.#setupQueue = null;
      listener(queued);
    }
    return () => this.#setupListeners.delete(listener);
  }

  async savePendingLogin(verifier: string | null): Promise<void> {
    if (!this.isNative) return;
    const store = await nativeStore();
    if (verifier) await store.set(PENDING_LOGIN_KEY, { verifier, at: Date.now() });
    else await store.delete(PENDING_LOGIN_KEY);
    await store.save();
  }

  async pendingLoginVerifier(): Promise<string | null> {
    if (!this.isNative) return null;
    const store = await nativeStore();
    const v = await store.get<{ verifier: string; at: number }>(PENDING_LOGIN_KEY);
    if (!v || Date.now() - v.at > PENDING_LOGIN_TTL_MS) return null;
    return v.verifier;
  }

  serverUrl(): string {
    if (!this.isNative) return '';
    return this.#serverUrl ?? '';
  }

  needsServerSetup(): boolean {
    return this.isNative && !this.#serverUrl;
  }

  async setServerUrl(url: string): Promise<void> {
    const normalized = normalizeServerUrl(url);
    if (!this.isNative) return;
    if (originOf(normalized) !== originOf(this.#serverUrl)) await this.setToken(null);
    const store = await nativeStore();
    await store.set('serverUrl', normalized);
    await store.save();
    this.#serverUrl = normalized;
  }

  async probeServer(normalized: string): Promise<void> {
    if (this.kind === 'desktop') {
      await run((await native()).probeServer(normalized));
      return;
    }
    const res = await fetch(`${normalized}/auth/config`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(String(res.status));
    await res.json();
  }

  absoluteUrl(path: string): string {
    const base = this.serverUrl() || window.location.origin;
    return new URL(path, base).toString();
  }

  wsUrl(path = '/ws'): string {
    const base = this.serverUrl() || window.location.origin;
    const url = new URL(path, base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    if (this.#token) url.searchParams.set('token', this.#token);
    return url.toString();
  }

  token(): string | null {
    return this.#token;
  }

  async setToken(token: string | null): Promise<void> {
    this.#token = token;
    if (!this.isNative) return;
    await this.#secureSet(token);
  }

  async forgetToken(rejected: string): Promise<void> {
    if (this.#token === rejected) this.#token = null;
    if (this.isNative && (await this.#secureGet()) === rejected) await this.#secureSet(null);
  }

  async #secureGet(): Promise<string | null> {
    try {
      const v = await run((await native()).secureGet(TOKEN_KEY));
      if (v) return v;
    } catch {}
    const store = await nativeStore();
    return (await store.get<string>(TOKEN_KEY)) ?? null;
  }

  async #secureSet(value: string | null): Promise<void> {
    let inKeyring = false;
    try {
      const commands = await native();
      if (value) await run(commands.secureSet(TOKEN_KEY, value));
      else await run(commands.secureDelete(TOKEN_KEY));
      inKeyring = true;
    } catch {}
    const store = await nativeStore();
    if (value && !inKeyring) await store.set(TOKEN_KEY, value);
    else await store.delete(TOKEN_KEY);
    await store.save();
  }

  async localDevice(): Promise<LocalDeviceBinding | null> {
    if (this.kind !== 'desktop') return null;
    const store = await nativeStore();
    const v = await store.get<LocalDeviceBinding>(DEVICE_KEY);
    return v && v.serverUrl === this.serverUrl() ? v : null;
  }

  async setLocalDevice(binding: LocalDeviceBinding | null): Promise<void> {
    if (this.kind !== 'desktop') return;
    const store = await nativeStore();
    if (binding) await store.set(DEVICE_KEY, binding);
    else await store.delete(DEVICE_KEY);
    await store.save();
  }

  async openExternal(url: string): Promise<void> {
    if (!this.isNative) {
      if (!isOpenableExternalUrl(url)) throw new Error('Only http, https and mailto links can be opened');
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    await run((await native()).openExternal(url));
  }

  async notify(opts: NotifyOptions): Promise<void> {
    if (this.isNative) {
      const n = await import('@tauri-apps/plugin-notification');
      if (this.#notifyGranted !== true) {
        let granted = await n.isPermissionGranted();
        if (!granted) granted = (await n.requestPermission()) === 'granted';
        this.#notifyGranted = granted;
      }
      if (!this.#notifyGranted) return;
      n.sendNotification({ title: opts.title, ...(opts.body ? { body: opts.body } : {}), ...(opts.link ? { extra: { link: opts.link } } : {}) });
      if (opts.link) {
        this.#lastNative = { link: opts.link, at: Date.now() };
        await this.#installNotificationClick(n);
      }
      return;
    }
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'default') await Notification.requestPermission();
    if (Notification.permission !== 'granted') return;
    const notification = new Notification(opts.title, { body: opts.body ?? '', icon: '/favicon.svg', ...(opts.silent ? { silent: true } : {}) });
    if (opts.link) {
      const link = opts.link;
      notification.onclick = () => {
        window.focus();
        navigateInApp(link);
      };
    }
  }

  async #installNotificationClick(n: typeof import('@tauri-apps/plugin-notification')): Promise<void> {
    if (this.#focusHookInstalled) return;
    this.#focusHookInstalled = true;
    const open = (link: string) => {
      this.#lastNative = null;
      void this.#showWindow();
      navigateInApp(link);
    };
    try {
      await n.onAction((action) => {
        const link = (action.notification?.extra as { link?: unknown } | undefined)?.link;
        if (typeof link === 'string') open(link);
        else if (this.#lastNative) open(this.#lastNative.link);
      });
    } catch {}
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().onFocusChanged(({ payload: focused }) => {
        const last = this.#lastNative;
        if (focused && last && Date.now() - last.at < NOTIFICATION_CLICK_WINDOW_MS) open(last.link);
      });
    } catch {
      window.addEventListener('focus', () => {
        const last = this.#lastNative;
        if (last && Date.now() - last.at < NOTIFICATION_CLICK_WINDOW_MS) open(last.link);
      });
    }
  }

  async revealWindow(): Promise<void> {
    if (this.kind !== 'desktop' || this.windowRole !== 'main') return;
    await run((await native()).appWindowReveal('app')).catch(() => {});
  }

  async #showWindow(): Promise<void> {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const w = getCurrentWindow();
      await w.unminimize();
      await w.show();
      await w.setFocus();
    } catch {}
  }

  async setBadge(count: number): Promise<void> {
    const n = Math.max(0, Math.floor(count));
    if (this.windowRole !== 'main') return;
    if (!this.isNative) {
      document.title = n > 0 ? `(${n}) Hive5` : 'Hive5';
      return;
    }
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setBadgeCount(n > 0 ? n : undefined);
    } catch {}
    if (this.kind === 'desktop') await run((await native()).setUnread(n)).catch(() => {});
  }

  get hostMetricsAvailable(): boolean {
    return this.kind === 'desktop';
  }

  async hostMetrics(): Promise<HostMetrics> {
    if (!this.hostMetricsAvailable) throw new Error(platformMessages.t('error.hostMetrics'));
    return normalizeHostMetrics(await run((await native()).hostMetrics()));
  }

  async appVersion(): Promise<string | null> {
    if (!this.isNative) return null;
    try {
      const { getVersion } = await import('@tauri-apps/api/app');
      return await getVersion();
    } catch {
      return null;
    }
  }

  isForeground(): boolean {
    return document.visibilityState === 'visible' && document.hasFocus();
  }

  async prepareAuthCallback(timeoutMs = 5 * 60_000): Promise<{ redirectUri: string; result: Promise<AuthCallback>; cancel: () => void }> {
    const unlisteners: UnlistenFn[] = [];
    let settle!: (v: AuthCallback) => void;
    const result = new Promise<AuthCallback>((resolve) => (settle = resolve));
    const timer = setTimeout(() => settle({ error: 'timeout' }), timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      for (const u of unlisteners) u();
    };
    const handleUrl = (raw: string) => {
      const cb = parseAuthUrl(raw);
      if (cb) settle(cb);
    };
    void result.then(() => {
      cleanup();
      if (this.#authHandler === handleUrl) this.#authHandler = null;
    });

    this.#authHandler = handleUrl;

    let redirectUri = 'hive5://auth';
    if (this.kind === 'desktop') {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisteners.push(await listen<string>('auth-callback', (e) => handleUrl(e.payload)));
        const port = await run((await native()).startAuthListener());
        redirectUri = `http://127.0.0.1:${port}/auth/callback`;
      } catch {}
    }
    return { redirectUri, result, cancel: () => settle({ error: 'cancelled' }) };
  }

  async checkForUpdate(channel: 'stable' | 'preview' = 'stable'): Promise<{ version: string; notes: string; install: () => Promise<void> } | null> {
    if (this.kind !== 'desktop') return null;
    const commands = await native();
    const update = await run(commands.appUpdateCheck(this.serverUrl(), channel));
    if (!update) return null;
    return {
      version: update.version,
      notes: update.notes,
      install: async () => {
        await run(commands.appUpdateInstall());
        const { relaunch } = await import('@tauri-apps/plugin-process');
        await relaunch();
      },
    };
  }
}

function navigateInApp(link: string): void {
  if (!link.startsWith('/')) return;
  window.history.pushState({}, '', link);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export const platform = new Platform();
