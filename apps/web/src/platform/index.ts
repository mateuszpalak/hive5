/**
 * Platform adapter: the ONLY place that talks to native (Tauri) APIs.
 *
 * Modules must use `platform.*` for anything native (opening links, notifications, badge, token
 * storage, server URL). In a plain browser every call has a sensible fallback, so the same UI runs
 * in the browser (dev, e2e), in the Tauri desktop app, and later in Tauri mobile.
 */
import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import type { UnlistenFn } from '@tauri-apps/api/event';
import type { HostMetrics_Serialize, SecureKey } from './bindings';
import { getLocale, subscribeLocale, type Locale } from '@/lib/i18n';
import { desktopCommands, run } from './commands';
import { PlatformCore } from './core';
import { PlatformLocalServer } from './local-server';
import { PlatformVps } from './vps';
import { installMacWindowChrome, isMacUserAgent } from './macos';
import { platformMessages } from './messages';

export { PlatformCore, runnerStateLabel } from './core';
export { LOCAL_SERVER_UNAVAILABLE, PlatformLocalServer, localServerSetupTokenSchema, nativeLocalServerStatusSchema } from './local-server';
export type { LocalServerState, LocalServerStatus, NativeLocalServerStatus } from './local-server';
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
  RunnerConfigureInput,
  TerminalOutput,
} from './core';

export type PlatformKind = 'web' | 'desktop' | 'mobile';

/**
 * Server address pre-filled on the first run of the native app. Set at build time with
 * `VITE_HIVE_DEFAULT_SERVER_URL` (e.g. your team's Tailscale URL); empty when not set.
 */
export const DEFAULT_SERVER_URL = ((import.meta.env['VITE_HIVE_DEFAULT_SERVER_URL'] as string | undefined) ?? '').trim();

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauri(): boolean {
  return typeof window !== 'undefined' && window.__TAURI_INTERNALS__ !== undefined;
}

function detectKind(): PlatformKind {
  if (!isTauri()) return 'web';
  const platform = (import.meta.env['TAURI_ENV_PLATFORM'] as string | undefined) ?? '';
  if (platform === 'android' || platform === 'ios' || /Android|iPhone|iPad/i.test(navigator.userAgent)) return 'mobile';
  return 'desktop';
}

const STORE_FILE = 'hive.json';
const TOKEN_KEY = 'session.token' satisfies SecureKey;
/** PKCE verifier of a native login in progress; survives a relaunch (cold-start deep link) */
const PENDING_LOGIN_KEY = 'auth.pending';
const PENDING_LOGIN_TTL_MS = 15 * 60_000;
/** a click on a native notification focuses the app: open its link when that happens soon after */
const NOTIFICATION_CLICK_WINDOW_MS = 2 * 60_000;

type StoreLike = { get<T>(key: string): Promise<T | undefined>; set(key: string, value: unknown): Promise<void>; delete(key: string): Promise<boolean>; save(): Promise<void> };
let storePromise: Promise<StoreLike> | null = null;
function nativeStore(): Promise<StoreLike> {
  storePromise ??= import('@tauri-apps/plugin-store').then(({ load }) => load(STORE_FILE, { defaults: {}, autoSave: 200 }) as Promise<StoreLike>);
  return storePromise;
}

/** the typed desktop commands (bindings.ts, generated from src-tauri) */
const native = desktopCommands;

/**
 * PLQ-485: hand the effective app language (D42: `UserSettings.locale`, 'system' resolved from the
 * OS / browser) to the native shell now and on every change, so the tray menu, the unread tooltip
 * and the macOS app menu follow it. Sends only real changes; a failed send is retried on the next
 * change. Returns the unsubscribe function.
 */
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

/** Normalise user input like "hive-server:10000" → "https://hive-server:10000". */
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
  /** in-app path opened when the notification is clicked (desktop: focuses the window) */
  link?: string;
  /** no OS sound (the app plays its own notification sound, PLQ-411) */
  silent?: boolean;
}

export type AuthCallback = { code: string } | { error: string };

/** `hive5://auth?code=…` / `?error=…` → callback (null for unrelated URLs). */
export function parseAuthUrl(raw: string): AuthCallback | null {
  try {
    const url = new URL(raw);
    const code = url.searchParams.get('code');
    const error = url.searchParams.get('error');
    if (code) return { code };
    if (error) return { error };
  } catch {
    /* not a URL */
  }
  return null;
}

/**
 * PLQ-477: `hive5://join?server=…` (the link in an org invite) → the normalized server address,
 * null for other URLs. It only pre-fills the first-run form; the person still presses „Połącz”.
 */
export function parseJoinUrl(raw: string): string | null {
  if (!raw.startsWith('hive5://join')) return null;
  try {
    const server = new URL(raw).searchParams.get('server');
    if (!server) return null;
    const normalized = normalizeServerUrl(server);
    return /^https?:\/\//.test(normalized) ? normalized : null;
  } catch {
    return null;
  }
}

/** PLQ-583: a setup link for the desktop app, `hive5://setup?server=<url>#token=<hive_setup_…>` */
export interface SetupLink {
  serverUrl: string;
  token: string;
}

/**
 * PLQ-583 (D64): `hive5://setup?server=…#token=…`, printed by the server installer → the
 * normalized server address and the one-time setup token (null for other or malformed URLs). It
 * only fills the forms in; the person still presses „Connect” and „Create account”.
 */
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

/** sessionStorage flag: the setup link that launched the app was handled (survives the reload after connecting) */
const LAUNCH_SETUP_LINK_SEEN = 'hive5.launchSetupLinkSeen';

/** true the first time in this window session (the flag holds no part of the link) */
function markLaunchSetupLinkSeen(): boolean {
  try {
    if (sessionStorage.getItem(LAUNCH_SETUP_LINK_SEEN)) return false;
    sessionStorage.setItem(LAUNCH_SETUP_LINK_SEEN, '1');
  } catch {
    /* storage blocked: hand it over (the token form is only prefilled) */
  }
  return true;
}

/** this desktop app's device registration on a server (paired with `platform.core`) */
export interface LocalDeviceBinding {
  serverUrl: string;
  deviceId: string;
  name: string;
}

const DEVICE_KEY = 'runner.device';

/**
 * Load of this computer (desktop app, `host_metrics` in src-tauri/src/host_metrics.rs). The
 * generated type allows `null` for floats (NaN serializes as null); this one has numbers only.
 */
export type HostMetrics = { [K in keyof HostMetrics_Serialize]: K extends 'battery' ? HostMetrics_Serialize[K] : NonNullable<HostMetrics_Serialize[K]> };

export function normalizeHostMetrics(m: HostMetrics_Serialize): HostMetrics {
  return { cpuPercent: m.cpuPercent ?? 0, cpuCount: m.cpuCount, memoryUsed: m.memoryUsed ?? 0, memoryTotal: m.memoryTotal ?? 0, battery: m.battery };
}

class Platform {
  readonly kind: PlatformKind = detectKind();
  /** local Hive5 Core daemon (desktop only, `core.available`) */
  readonly core = new PlatformCore(this.kind === 'desktop');
  /** Hive5 server on this computer through Docker (desktop only, `localServer.available`; PLQ-526) */
  readonly localServer = new PlatformLocalServer(this.kind === 'desktop');
  /** runner install on a VPS over SSH and the local Tailscale status (desktop only, `vps.available`; PLQ-533) */
  readonly vps = new PlatformVps(this.kind === 'desktop');
  #serverUrl: string | null = null;
  #token: string | null = null;
  #ready: Promise<void> | null = null;
  #notifyGranted: boolean | null = null;
  #lastNative: { link: string; at: number } | null = null;
  #focusHookInstalled = false;
  /** active prepareAuthCallback() handler (deep links outside it are "late") */
  #authHandler: ((url: string) => void) | null = null;
  readonly #lateAuth = new Set<(cb: AuthCallback) => void>();
  readonly #joinListeners = new Set<(serverUrl: string) => void>();
  #joinQueue: string | null = null;
  readonly #setupListeners = new Set<(link: SetupLink) => void>();
  #setupQueue: SetupLink | null = null;
  #lateAuthQueue: AuthCallback[] = [];

  get isNative(): boolean {
    return this.kind !== 'web';
  }

  /** Load persisted settings (server URL, token). Call once before rendering. */
  init(): Promise<void> {
    this.#ready ??= (async () => {
      if (!this.isNative) return;
      if (this.kind === 'desktop' && isMacUserAgent()) installMacWindowChrome();
      if (this.kind === 'desktop') followAppLocale(async (locale) => run((await native()).setLocale(locale)));
      const store = await nativeStore();
      this.#serverUrl = (await store.get<string>('serverUrl')) ?? null;
      this.#token = await this.#secureGet();
      await this.#watchDeepLinks();
    })();
    return this.#ready;
  }

  /**
   * hive5://auth links that arrive while no login is waiting for them (cold start, relaunch,
   * second instance) are queued for `onLateAuthCallback`, and the launch URL is read once.
   */
  async #watchDeepLinks(): Promise<void> {
    try {
      const dl = await import('@tauri-apps/plugin-deep-link');
      const route = (raw: string, atLaunch = false) => {
        const setup = parseSetupUrl(raw);
        if (setup) {
          // the launch URL is reported again after every page load; hand it over only once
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
    } catch {
      /* deep links unavailable (browser / unsupported platform) */
    }
  }

  /** Subscribe to auth callbacks that arrived outside an active login (queued ones are replayed). */
  onLateAuthCallback(listener: (cb: AuthCallback) => void): () => void {
    this.#lateAuth.add(listener);
    const queued = this.#lateAuthQueue;
    this.#lateAuthQueue = [];
    for (const cb of queued) listener(cb);
    return () => this.#lateAuth.delete(listener);
  }

  /** PLQ-477: subscribe to invite links (`hive5://join?server=…`); one that opened the app is replayed. */
  onJoinLink(listener: (serverUrl: string) => void): () => void {
    this.#joinListeners.add(listener);
    if (this.#joinQueue) {
      listener(this.#joinQueue);
      this.#joinQueue = null;
    }
    return () => this.#joinListeners.delete(listener);
  }

  /** PLQ-583: subscribe to setup links (`hive5://setup?server=…#token=…`); one that opened the app is replayed once. */
  onSetupLink(listener: (link: SetupLink) => void): () => void {
    this.#setupListeners.add(listener);
    if (this.#setupQueue) {
      const queued = this.#setupQueue;
      this.#setupQueue = null;
      listener(queued);
    }
    return () => this.#setupListeners.delete(listener);
  }

  /** Remember the PKCE verifier of a native login so a late/cold-start code can still be exchanged. */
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

  // ---- server -----------------------------------------------------------------------------------

  /**
   * Base URL for API/WS calls. Browser: same origin ('': Vite proxies in dev). Native: the
   * configured server (asked on first run).
   */
  serverUrl(): string {
    if (!this.isNative) return '';
    return this.#serverUrl ?? '';
  }

  /** Native apps must pick a server before anything else. */
  needsServerSetup(): boolean {
    return this.isNative && !this.#serverUrl;
  }

  async setServerUrl(url: string): Promise<void> {
    const normalized = normalizeServerUrl(url);
    if (!this.isNative) return; // the browser always talks to its own origin
    const store = await nativeStore();
    await store.set('serverUrl', normalized);
    await store.save();
    this.#serverUrl = normalized;
  }

  /**
   * Is there a Hive5 server at this (normalized) address? Desktop asks Rust (`probe_server`): the
   * webview's CSP only reaches the server it is already configured for (PLQ-420). Rejects when not.
   */
  async probeServer(normalized: string): Promise<void> {
    if (this.kind === 'desktop') {
      await run((await native()).probeServer(normalized));
      return;
    }
    const res = await fetch(`${normalized}/auth/config`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(String(res.status));
    await res.json();
  }

  /** Absolute URL for a server path (for links opened outside the app). */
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

  // ---- session token (native only; the browser uses an httpOnly cookie) -------------------------

  token(): string | null {
    return this.#token;
  }

  async setToken(token: string | null): Promise<void> {
    this.#token = token;
    if (!this.isNative) return;
    await this.#secureSet(token);
  }

  /** OS keychain via Rust commands; falls back to the app store (e.g. on mobile / no keyring). */
  async #secureGet(): Promise<string | null> {
    try {
      const v = await run((await native()).secureGet(TOKEN_KEY));
      if (v) return v;
    } catch {
      /* keyring unavailable */
    }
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
    } catch {
      /* keyring unavailable */
    }
    const store = await nativeStore();
    if (value && !inKeyring) await store.set(TOKEN_KEY, value);
    else await store.delete(TOKEN_KEY);
    await store.save();
  }

  // ---- this device (desktop runner pairing) ----------------------------------------------------

  /** device id of this app on the current server (null = not paired / browser) */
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

  // ---- native features ------------------------------------------------------------------------

  /** Open a URL in the system browser (native) or a new tab (web). */
  async openExternal(url: string): Promise<void> {
    if (!this.isNative) {
      window.open(url, '_blank', 'noopener,noreferrer');
      return;
    }
    // Rust checks the URL (https:, mailto:, loopback / configured-server http:); the webview has no
    // opener permissions of its own (PLQ-420)
    await run((await native()).openExternal(url));
  }

  /** System notification (native) or the browser Notification API when permitted. */
  async notify(opts: NotifyOptions): Promise<void> {
    if (this.isNative) {
      const n = await import('@tauri-apps/plugin-notification');
      if (this.#notifyGranted !== true) {
        let granted = await n.isPermissionGranted();
        if (!granted) granted = (await n.requestPermission()) === 'granted';
        this.#notifyGranted = granted;
      }
      if (!this.#notifyGranted) return;
      // no `sound` → the native notification is silent on macOS/Windows; the app's own bee buzz
      // (lib/notification-sound) is the only sound, never two at once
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

  /**
   * Desktop notifications have no click callback in Tauri: clicking one focuses the app window, so
   * the first focus shortly after a notification opens its link. Mobile gets the real action event.
   */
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
    } catch {
      /* not supported on desktop */
    }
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

  /**
   * The desktop window stays hidden (macOS: on screen at alpha 0, so the page still renders) until
   * its first frame is painted (src-tauri/src/startup.rs, PLQ-469). The startup splash reveals it
   * itself (public/splash/splash.js); this is the reveal for a load without a splash, once the app
   * has painted. Idempotent on the Rust side.
   */
  async revealWindow(): Promise<void> {
    if (this.kind !== 'desktop') return;
    await run((await native()).appWindowReveal('app')).catch(() => {});
  }

  async #showWindow(): Promise<void> {
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      const w = getCurrentWindow();
      await w.unminimize();
      await w.show();
      await w.setFocus();
    } catch {
      /* ignore */
    }
  }

  /** Unread badge: dock/taskbar badge + tray tooltip (native) or the document title (web). */
  async setBadge(count: number): Promise<void> {
    const n = Math.max(0, Math.floor(count));
    if (!this.isNative) {
      document.title = n > 0 ? `(${n}) Hive5` : 'Hive5';
      return;
    }
    try {
      const { getCurrentWindow } = await import('@tauri-apps/api/window');
      await getCurrentWindow().setBadgeCount(n > 0 ? n : undefined);
    } catch {
      /* not supported on this OS */
    }
    if (this.kind === 'desktop') await run((await native()).setUnread(n)).catch(() => {});
  }

  /** CPU / RAM / battery of this computer are readable (desktop app only) */
  get hostMetricsAvailable(): boolean {
    return this.kind === 'desktop';
  }

  /** current load of this computer; rejects outside the desktop app */
  async hostMetrics(): Promise<HostMetrics> {
    if (!this.hostMetricsAvailable) throw new Error(platformMessages.t('error.hostMetrics'));
    return normalizeHostMetrics(await run((await native()).hostMetrics()));
  }

  /** version of the native app (null in the browser) */
  async appVersion(): Promise<string | null> {
    if (!this.isNative) return null;
    try {
      const { getVersion } = await import('@tauri-apps/api/app');
      return await getVersion();
    } catch {
      return null;
    }
  }

  /** Is the app window visible and focused (to skip notifications while the user is looking)? */
  isForeground(): boolean {
    return document.visibilityState === 'visible' && document.hasFocus();
  }

  // ---- login callback (desktop/mobile Google sign-in) -----------------------------------------

  /**
   * Prepare a redirect URI for the native Google login and a promise for the callback.
   * Desktop prefers a loopback listener on 127.0.0.1 (works in `tauri dev` on every OS) and falls
   * back to the `hive5://auth` deep link; mobile uses the deep link.
   */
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

    // deep links are routed by the global listener installed in init()
    this.#authHandler = handleUrl;

    let redirectUri = 'hive5://auth';
    if (this.kind === 'desktop') {
      try {
        const { listen } = await import('@tauri-apps/api/event');
        unlisteners.push(await listen<string>('auth-callback', (e) => handleUrl(e.payload)));
        const port = await run((await native()).startAuthListener());
        redirectUri = `http://127.0.0.1:${port}/auth/callback`;
      } catch {
        /* loopback unavailable → deep link */
      }
    }
    return { redirectUri, result, cancel: () => settle({ error: 'cancelled' }) };
  }

  // ---- updates (desktop) ----------------------------------------------------------------------

  /**
   * Check for an app update; returns a function that installs it and restarts, or null when the
   * app is up to date. Throws when the check itself fails (network, signature, server) so the UI
   * never claims "latest version" without knowing.
   */
  async checkForUpdate(channel: 'stable' | 'preview' = 'stable'): Promise<{ version: string; notes: string; install: () => Promise<void> } | null> {
    if (this.kind !== 'desktop') return null;
    // the Rust side asks this server's updater proxy (/api/desktop/updates/…?channel=…, D23)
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

/** Client-side navigation to an in-app path (TanStack Router listens to popstate). */
function navigateInApp(link: string): void {
  if (!link.startsWith('/')) return;
  window.history.pushState({}, '', link);
  window.dispatchEvent(new PopStateEvent('popstate'));
}

export const platform = new Platform();
