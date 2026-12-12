import type { UnlistenFn } from '@tauri-apps/api/event';
import type { CoreRepoCloneDone, CoreRepoCloneProgress, CoreRunnerInfo, DeviceHerdrSettings } from '@hive/contracts';
import type * as B from './bindings';
import { CoreUnavailableError, desktopCommands, run, type DesktopCommands } from './commands';
import { platformMessages } from './messages';

export type CoreSettings = B.CoreSettings_Serialize;
export type CoreInfo = B.CoreInfo_Serialize;
export type LocalClaudeStatus = B.LocalClaudeStatus_Serialize;
export type LocalDeviceInfo = B.LocalDeviceInfo_Serialize;
export type RunnerConfigureInput = B.RunnerConfigureInput_Deserialize;
export type TerminalStartInput = B.TerminalStartInput_Deserialize;
export type LocalCoreSession = B.LocalCoreSession_Serialize;
export type CoreScreen = B.CoreScreen_Serialize;
export type LocalHerdrProbe = B.LocalHerdrProbe_Serialize;
export type LocalHerdrStatus = B.LocalHerdrStatus_Serialize;
export type AttachMode = B.AttachMode;
export type ApprovalDecision = B.ApprovalDecision;
export type CoreAttachment = B.CoreAttachment_Serialize;
export type RepoCloneInput = B.RepoCloneInput_Deserialize;
export type RepoCloneStarted = B.RepoCloneStarted;
export type RepoCloneSignal = { kind: 'progress'; data: CoreRepoCloneProgress } | { kind: 'done'; data: CoreRepoCloneDone };

export interface TerminalOutput {
  attachmentId: string;
  sessionId: string;
  outputSeq: number;
  dataBase64: string;
}

type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;
type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type CommandName = keyof DesktopCommands;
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

  async #cmd<K extends CommandName>(name: K, ...args: Parameters<DesktopCommands[K]>): Promise<Data<K>> {
    if (!this.available) throw new CoreUnavailableError();
    const fn = (await this.#commands())[name] as ((...a: Parameters<DesktopCommands[K]>) => ReturnType<DesktopCommands[K]>) | undefined;
    if (!fn) throw new Error(platformMessages.t('error.noCommand', { name }));
    return run<Data<K>>(fn(...args) as never);
  }

  info(): Promise<CoreInfo> {
    return this.#cmd('coreInfo');
  }

  async start(): Promise<void> {
    await this.#cmd('coreStart');
  }

  async stop(drain = true): Promise<void> {
    await this.#cmd('coreStop', drain);
  }

  runnerStatus(): Promise<CoreRunnerInfo> {
    return this.#cmd('coreRunnerStatus');
  }

  herdrStatus(): Promise<LocalHerdrStatus> {
    return this.#cmd('coreHerdrStatus');
  }

  configureHerdr(settings: DeviceHerdrSettings): Promise<LocalHerdrStatus> {
    return this.#cmd('coreHerdrConfigure', settings);
  }

  listSessions(): Promise<LocalCoreSession[]> {
    return this.#cmd('coreSessionList', false);
  }

  approve(sessionId: string, requestId: string, decision: ApprovalDecision): Promise<LocalCoreSession> {
    return this.#cmd('coreSessionApprove', sessionId, requestId, decision);
  }

  configureRunner(input: RunnerConfigureInput): Promise<CoreRunnerInfo> {
    return this.#cmd('coreRunnerConfigure', input);
  }

  disableRunner(forget = false): Promise<CoreRunnerInfo> {
    return this.#cmd('coreRunnerDisable', forget);
  }

  isPaired(): Promise<boolean> {
    return this.available ? this.#cmd('coreRunnerPaired') : Promise.resolve(false);
  }

  async setKeepRunning(keep: boolean): Promise<void> {
    await this.#cmd('coreSetKeepRunning', keep);
  }

  claudeStatus(): Promise<LocalClaudeStatus> {
    return this.#cmd('claudeStatus');
  }

  claudeLogin(): Promise<LocalClaudeStatus> {
    return this.#cmd('claudeLogin');
  }

  cancelClaudeLogin(): Promise<boolean> {
    return this.#cmd('claudeLoginCancel');
  }

  pickFolder(title?: string): Promise<string | null> {
    return this.#cmd('pickFolder', title || null);
  }

  async checkRepoPath(path: string): Promise<void> {
    await this.#cmd('checkRepoPath', path);
  }

  cloneRepo(input: RepoCloneInput): Promise<RepoCloneStarted> {
    return this.#cmd('coreRepoClone', input);
  }

  cancelClone(cloneId: string): Promise<boolean> {
    return this.#cmd('coreRepoCloneCancel', cloneId);
  }

  onRepoClone(handler: (signal: RepoCloneSignal) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://repo-clone', handler);
  }

  deviceInfo(): Promise<LocalDeviceInfo> {
    return this.#cmd('deviceInfo');
  }

  startTerminal(input: TerminalStartInput): Promise<LocalCoreSession> {
    return this.#cmd('coreTerminalStart', input);
  }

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

  readTranscript(sessionId: string): Promise<string> {
    return this.#cmd('coreSessionTranscript', sessionId);
  }

  onTerminalOutput(handler: (out: TerminalOutput) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://terminal-output', handler);
  }

  onDetached(handler: (d: { attachmentId: string; sessionId: string; reason: string }) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://detached', handler);
  }

  onEvent(handler: (event: { seq: number; type: string; sessionId?: string; data: unknown }) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://event', handler);
  }

  onState(handler: (state: { connected: boolean }) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen('core://state', handler);
  }
}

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
