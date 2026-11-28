/**
 * `platform.core` — the local Hive5 Core daemon of the desktop app (docs/HIVE-CORE.md §12).
 *
 * Only the Tauri desktop app has it (Rust commands in apps/desktop/src-tauri/src/core.rs); in the
 * browser and on mobile `available` is false and every call rejects with CoreUnavailableError.
 */
import type { UnlistenFn } from '@tauri-apps/api/event';
import type { CoreRunnerInfo, CoreSessionLifecycle, CoreSessionStatus, DeviceHerdrSettings, Id } from '@hive/contracts';

export interface CoreSettings {
  /** "Działaj w tle po zamknięciu aplikacji" */
  keepRunning: boolean;
  /** "Udostępniaj to urządzenie" */
  shareDevice: boolean;
  server: string | null;
}

export interface CoreInfo {
  installed: boolean;
  connected: boolean;
  socket: string;
  stateDir: string;
  sidecar: string | null;
  version: string | null;
  daemonId: string | null;
  error: string | null;
  settings: CoreSettings;
}

/** `claude auth status --json` of this computer */
export interface LocalClaudeStatus {
  installed: boolean;
  path: string | null;
  version: string | null;
  loggedIn: boolean;
  email: string | null;
  plan: string | null;
  organization: string | null;
  authMethod: string | null;
  error: string | null;
}

export interface LocalDeviceInfo {
  hostname: string | null;
  os: string;
  arch: string;
}

export interface RunnerConfigureInput {
  server: string;
  /** a token from a pairing that just finished (stored in the OS keychain); omitted = the stored one */
  deviceToken?: string;
  /** project id → local repository path (null removes the mapping) */
  projects?: Record<Id, string | null>;
  enable?: boolean;
  maxConcurrentRuns?: number;
}

/** Local session as the daemon reports it (subset of CoreSession used by the UI). */
export interface LocalCoreSession {
  id: string;
  kind: 'agent' | 'terminal';
  name: string | null;
  labels: Record<string, string>;
  status: CoreSessionStatus;
  statusReason: string | null;
  lifecycle: CoreSessionLifecycle;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  pendingApprovals: { requestId: string; tool: string; title: string; detail: string | null; createdAt: string }[];
}

/** text screen of a terminal session (vt100 state) */
export interface CoreScreen {
  cols: number;
  rows: number;
  lines: string[];
  cursor: { row: number; col: number; visible: boolean };
  title?: string | null;
}

/** one herdr socket the local daemon found (`herdr.status`): `core` = herdr core (`hc`, the Herdr app), `legacy` = herdr TUI */
export interface LocalHerdrProbe {
  name: string;
  flavor: 'core' | 'legacy';
  socket: string;
  ok: boolean;
  version: string | null;
  error: string | null;
}

/** `herdr.status` of the local daemon (docs/HIVE-CORE.md §17) */
export interface LocalHerdrStatus {
  settings: DeviceHerdrSettings;
  available: boolean;
  /** absent on hive-core builds older than herdr core support */
  probes?: LocalHerdrProbe[];
  exportTarget?: string | null;
  searched?: string[];
  exported: number;
  imported: number;
  lastError: string | null;
}

export type AttachMode = 'observe' | 'control';

export interface CoreAttachment {
  attachmentId: string;
  session: LocalCoreSession & { terminal?: { cols: number; rows: number; controller: string | null; exitCode: number | null } | null };
  screen: CoreScreen | null;
}

/** `terminal.output` notification of one attachment */
export interface TerminalOutput {
  attachmentId: string;
  sessionId: string;
  outputSeq: number;
  dataBase64: string;
}

/** JSON-RPC error forwarded from the daemon */
export class CoreCallError extends Error {
  override name = 'CoreCallError';
  readonly code: number;
  readonly data: unknown;
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.code = code;
    this.data = data;
  }
  get reason(): string | undefined {
    const d = this.data as { reason?: unknown } | undefined;
    return typeof d?.reason === 'string' ? d.reason : undefined;
  }
}

export class CoreUnavailableError extends Error {
  override name = 'CoreUnavailableError';
  constructor() {
    super('Hive5 Core jest dostępny tylko w aplikacji desktop Hive5');
  }
}

function toError(err: unknown): Error {
  if (err instanceof Error) return err;
  if (err && typeof err === 'object' && 'message' in err) {
    const e = err as { code?: unknown; message: unknown; data?: unknown };
    return new CoreCallError(typeof e.code === 'number' ? e.code : -32603, String(e.message), e.data);
  }
  return new Error(String(err));
}

type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;

const defaultInvoke: Invoke = async (cmd, args) => (await import('@tauri-apps/api/core')).invoke(cmd, args);
const defaultListen: Listen = async (event, handler) => (await import('@tauri-apps/api/event')).listen(event, (e) => handler(e.payload as never));

export class PlatformCore {
  readonly available: boolean;
  readonly #invoke: Invoke;
  readonly #listen: Listen;

  constructor(available: boolean, deps: { invoke?: Invoke; listen?: Listen } = {}) {
    this.available = available;
    this.#invoke = deps.invoke ?? defaultInvoke;
    this.#listen = deps.listen ?? defaultListen;
  }

  async #cmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
    if (!this.available) throw new CoreUnavailableError();
    try {
      return await this.#invoke<T>(cmd, args);
    } catch (err) {
      throw toError(err);
    }
  }

  info(): Promise<CoreInfo> {
    return this.#cmd('core_info');
  }

  /** connect to (or start) the local daemon */
  start(): Promise<void> {
    return this.#cmd('core_start');
  }

  stop(drain = true): Promise<void> {
    return this.#cmd('core_stop', { drain });
  }

  /** allow-listed daemon method (server.status, session.*, terminal.*, runner.status) */
  call<T = unknown>(method: string, params?: unknown): Promise<T> {
    return this.#cmd('core_call', { method, params: params ?? null });
  }

  async runnerStatus(): Promise<CoreRunnerInfo> {
    return (await this.call<{ runner: CoreRunnerInfo }>('runner.status')).runner;
  }

  /** herdr integration on this computer: the herdr found, counts, last error */
  async herdrStatus(): Promise<LocalHerdrStatus> {
    return (await this.call<{ herdr: LocalHerdrStatus }>('herdr.status')).herdr;
  }

  /** local herdr opt-in (used when the server cannot store the device setting) */
  async configureHerdr(settings: DeviceHerdrSettings): Promise<LocalHerdrStatus> {
    return (await this.call<{ herdr: LocalHerdrStatus }>('herdr.configure', settings)).herdr;
  }

  async listSessions(): Promise<LocalCoreSession[]> {
    return (await this.call<{ sessions: LocalCoreSession[] }>('session.list', { includeExited: false })).sessions;
  }

  async configureRunner(input: RunnerConfigureInput): Promise<CoreRunnerInfo> {
    return (await this.#cmd<{ runner: CoreRunnerInfo }>('core_runner_configure', { input })).runner;
  }

  async disableRunner(forget = false): Promise<CoreRunnerInfo> {
    return (await this.#cmd<{ runner: CoreRunnerInfo }>('core_runner_disable', { forget })).runner;
  }

  /** a device token is in the OS keychain */
  isPaired(): Promise<boolean> {
    return this.available ? this.#cmd('core_runner_paired') : Promise.resolve(false);
  }

  setKeepRunning(keep: boolean): Promise<void> {
    return this.#cmd('core_set_keep_running', { keep });
  }

  claudeStatus(): Promise<LocalClaudeStatus> {
    return this.#cmd('claude_status');
  }

  pickFolder(title?: string): Promise<string | null> {
    return this.#cmd('pick_folder', title ? { title } : {});
  }

  /** rejects with a Polish message when the path is not a local git repository */
  checkRepoPath(path: string): Promise<void> {
    return this.#cmd('check_repo_path', { path });
  }

  deviceInfo(): Promise<LocalDeviceInfo> {
    return this.#cmd('device_info');
  }

  // ---- terminals and live sessions (docs/HIVE-CORE.md §7) --------------------------------------

  /** start a terminal (the user's shell) in a mapped project directory */
  async startTerminal(input: { cwd: string; cols: number; rows: number; name?: string }): Promise<LocalCoreSession> {
    return (await this.#cmd<{ session: LocalCoreSession }>('core_terminal_start', { input })).session;
  }

  /**
   * Live attachment: `observe` only watches, `control` may type (one controller at a time —
   * `force` takes control over from whoever has it; they get `session.detached`).
   */
  attach(sessionId: string, mode: AttachMode, force = false): Promise<CoreAttachment> {
    return this.call<CoreAttachment>('session.attach', { sessionId, mode, force });
  }

  async detach(attachmentId: string): Promise<void> {
    await this.call('session.detach', { attachmentId });
  }

  async terminalInput(sessionId: string, data: string): Promise<void> {
    await this.call('terminal.input', { sessionId, data });
  }

  async terminalResize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.call('terminal.resize', { sessionId, cols, rows });
  }

  /** transcript (markdown) of an agent session, or the screen of a terminal */
  async readTranscript(sessionId: string): Promise<string> {
    return (await this.call<{ text: string }>('session.read', { sessionId, format: 'transcript' })).text;
  }

  async killSession(sessionId: string): Promise<void> {
    await this.call('session.kill', { sessionId });
  }

  onTerminalOutput(handler: (out: TerminalOutput) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://terminal-output', handler);
  }

  /** an attachment ended (another client took control with force, too slow, session exited) */
  onDetached(handler: (d: { attachmentId: string; sessionId: string; reason: string }) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://detached', handler);
  }

  /** daemon events (CoreEvent) of the local daemon */
  onEvent(handler: (event: { seq: number; type: string; sessionId?: string; data: unknown }) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://event', handler);
  }

  /** connection to the daemon dropped / came back */
  onState(handler: (state: { connected: boolean }) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://state', handler);
  }
}

/** Human label of the runner state (CoreRunnerInfo.state). */
export function runnerStateLabel(state: CoreRunnerInfo['state'] | null | undefined): { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info' } {
  switch (state) {
    case 'online':
      return { label: 'Połączone z serwerem', tone: 'success' };
    case 'connecting':
      return { label: 'Łączenie…', tone: 'info' };
    case 'offline':
      return { label: 'Brak połączenia z serwerem', tone: 'warning' };
    case 'unauthorized':
      return { label: 'Token urządzenia odrzucony — sparuj ponownie', tone: 'danger' };
    case 'revoked':
      return { label: 'Urządzenie usunięte na serwerze — sparuj ponownie', tone: 'danger' };
    case 'disabled':
      return { label: 'Nie udostępniane', tone: 'neutral' };
    default:
      return { label: 'Nieznany stan', tone: 'neutral' };
  }
}
