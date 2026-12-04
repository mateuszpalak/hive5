/**
 * `platform.core`: the local Hive5 Core daemon of the desktop app (docs/HIVE5-CORE.md §12).
 *
 * Only the Tauri desktop app has it (typed Rust commands in apps/desktop/src-tauri/src/commands.rs,
 * PLQ-423); in the browser and on mobile `available` is false and every call rejects with
 * CoreUnavailableError. Failed commands reject with `PlatformCommandError` (`error.kind`).
 *
 * The webview cannot name daemon methods: each one the UI needs has its own command.
 */
import type { UnlistenFn } from '@tauri-apps/api/event';
import type { CoreRunnerInfo, DeviceHerdrSettings } from '@hive/contracts';
import type * as B from './bindings';
import { CoreUnavailableError, desktopCommands, run, type DesktopCommands } from './commands';
import { platformMessages } from './messages';

// The shapes Rust sends (`*_Serialize`) and accepts (`*_Deserialize`), generated from src-tauri/src/ipc.rs.
export type CoreSettings = B.CoreSettings_Serialize;
export type CoreInfo = B.CoreInfo_Serialize;
/** `claude auth status --json` of this computer */
export type LocalClaudeStatus = B.LocalClaudeStatus_Serialize;
export type LocalDeviceInfo = B.LocalDeviceInfo_Serialize;
export type RunnerConfigureInput = B.RunnerConfigureInput_Deserialize;
export type TerminalStartInput = B.TerminalStartInput_Deserialize;
/** Local session as the daemon reports it (subset of CoreSession used by the UI). */
export type LocalCoreSession = B.LocalCoreSession_Serialize;
/** text screen of a terminal session (vt100 state) */
export type CoreScreen = B.CoreScreen_Serialize;
/** one herdr socket the local daemon found (`herdr.status`): `core` = herdr core (`hc`, the Herdr app), `legacy` = herdr TUI */
export type LocalHerdrProbe = B.LocalHerdrProbe_Serialize;
/** `herdr.status` of the local daemon (docs/HIVE5-CORE.md §17); `probes` is null on hive5-core builds older than herdr core support */
export type LocalHerdrStatus = B.LocalHerdrStatus_Serialize;
export type AttachMode = B.AttachMode;
export type ApprovalDecision = B.ApprovalDecision;
export type CoreAttachment = B.CoreAttachment_Serialize;

/** `terminal.output` notification of one attachment */
export interface TerminalOutput {
  attachmentId: string;
  sessionId: string;
  outputSeq: number;
  dataBase64: string;
}

type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;
/** the generated command accessors; tests pass the subset they exercise */
type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type CommandName = keyof DesktopCommands;
/** what a command resolves to once unwrapped */
type Data<K extends CommandName> = Extract<Awaited<ReturnType<DesktopCommands[K]>>, { status: 'ok' }>['data'];

const defaultListen: Listen = async (event, handler) => (await import('@tauri-apps/api/event')).listen(event, (e) => handler(e.payload as never));

export class PlatformCore {
  readonly available: boolean;
  readonly #commands: LoadCommands;
  readonly #listen: Listen;

  constructor(available: boolean, deps: { commands?: LoadCommands; listen?: Listen } = {}) {
    this.available = available;
    this.#commands = deps.commands ?? desktopCommands;
    this.#listen = deps.listen ?? defaultListen;
  }

  /** run one generated command (desktop only) and unwrap its result */
  async #cmd<K extends CommandName>(name: K, ...args: Parameters<DesktopCommands[K]>): Promise<Data<K>> {
    if (!this.available) throw new CoreUnavailableError();
    const fn = (await this.#commands())[name] as ((...a: Parameters<DesktopCommands[K]>) => ReturnType<DesktopCommands[K]>) | undefined;
    if (!fn) throw new Error(platformMessages.t('error.noCommand', { name }));
    // the accessor's own result type, narrowed to this command by K
    return run<Data<K>>(fn(...args) as never);
  }

  info(): Promise<CoreInfo> {
    return this.#cmd('coreInfo');
  }

  /** connect to (or start) the local daemon */
  async start(): Promise<void> {
    await this.#cmd('coreStart');
  }

  async stop(drain = true): Promise<void> {
    await this.#cmd('coreStop', drain);
  }

  runnerStatus(): Promise<CoreRunnerInfo> {
    return this.#cmd('coreRunnerStatus');
  }

  /** herdr integration on this computer: the herdr found, counts, last error */
  herdrStatus(): Promise<LocalHerdrStatus> {
    return this.#cmd('coreHerdrStatus');
  }

  /** local herdr opt-in (used when the server cannot store the device setting) */
  configureHerdr(settings: DeviceHerdrSettings): Promise<LocalHerdrStatus> {
    return this.#cmd('coreHerdrConfigure', settings);
  }

  listSessions(): Promise<LocalCoreSession[]> {
    return this.#cmd('coreSessionList', false);
  }

  /** a person's answer to a tool approval of a local session (decided on this desktop) */
  approve(sessionId: string, requestId: string, decision: ApprovalDecision): Promise<LocalCoreSession> {
    return this.#cmd('coreSessionApprove', sessionId, requestId, decision);
  }

  configureRunner(input: RunnerConfigureInput): Promise<CoreRunnerInfo> {
    return this.#cmd('coreRunnerConfigure', input);
  }

  disableRunner(forget = false): Promise<CoreRunnerInfo> {
    return this.#cmd('coreRunnerDisable', forget);
  }

  /** a device token is in the OS keychain */
  isPaired(): Promise<boolean> {
    return this.available ? this.#cmd('coreRunnerPaired') : Promise.resolve(false);
  }

  async setKeepRunning(keep: boolean): Promise<void> {
    await this.#cmd('coreSetKeepRunning', keep);
  }

  claudeStatus(): Promise<LocalClaudeStatus> {
    return this.#cmd('claudeStatus');
  }

  /**
   * "Log in to Claude" on this computer (PLQ-587): the desktop runs `claude auth login` (a fixed
   * command, nothing passed from here), which opens the system browser. Resolves with the new
   * status once the CLI is done (at most 5 minutes); Hive5 Core then reports it to the server.
   */
  claudeLogin(): Promise<LocalClaudeStatus> {
    return this.#cmd('claudeLogin');
  }

  /** stop a running `claudeLogin` (it then rejects); false when none runs */
  cancelClaudeLogin(): Promise<boolean> {
    return this.#cmd('claudeLoginCancel');
  }

  pickFolder(title?: string): Promise<string | null> {
    return this.#cmd('pickFolder', title || null);
  }

  /** rejects with a Polish message (`kind: 'InvalidArgument'`) when the path is not a local git repository */
  async checkRepoPath(path: string): Promise<void> {
    await this.#cmd('checkRepoPath', path);
  }

  deviceInfo(): Promise<LocalDeviceInfo> {
    return this.#cmd('deviceInfo');
  }

  // ---- terminals and live sessions (docs/HIVE5-CORE.md §7) --------------------------------------

  /** start a terminal (the user's shell) in a mapped project directory */
  startTerminal(input: TerminalStartInput): Promise<LocalCoreSession> {
    return this.#cmd('coreTerminalStart', input);
  }

  /**
   * Live attachment: `observe` only watches, `control` may type (one controller at a time:
   * `force` takes control over from whoever has it; they get `session.detached`). Someone else
   * controlling it rejects with `kind: 'Core'`, `reason: 'not_controller'`.
   */
  attach(sessionId: string, mode: AttachMode, force = false): Promise<CoreAttachment> {
    return this.#cmd('coreSessionAttach', sessionId, mode, force);
  }

  async detach(attachmentId: string): Promise<void> {
    await this.#cmd('coreSessionDetach', attachmentId);
  }

  async terminalInput(sessionId: string, data: string): Promise<void> {
    await this.#cmd('coreTerminalInput', sessionId, data);
  }

  async terminalResize(sessionId: string, cols: number, rows: number): Promise<void> {
    await this.#cmd('coreTerminalResize', sessionId, cols, rows);
  }

  /** transcript (markdown) of an agent session, or the screen of a terminal */
  readTranscript(sessionId: string): Promise<string> {
    return this.#cmd('coreSessionTranscript', sessionId);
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
  const { t } = platformMessages;
  switch (state) {
    case 'online':
      return { label: t('runner.online'), tone: 'success' };
    case 'connecting':
      return { label: t('runner.connecting'), tone: 'info' };
    case 'offline':
      return { label: t('runner.offline'), tone: 'warning' };
    case 'unauthorized':
      return { label: t('runner.unauthorized'), tone: 'danger' };
    case 'revoked':
      return { label: t('runner.revoked'), tone: 'danger' };
    case 'disabled':
      return { label: t('runner.disabled'), tone: 'neutral' };
    default:
      return { label: t('runner.unknown'), tone: 'neutral' };
  }
}
