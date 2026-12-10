import type { CommandError_Serialize, commands } from './bindings';
import { platformMessages } from './messages';

export type CommandError = CommandError_Serialize;
export type DesktopCommands = typeof commands;
export type CommandErrorKind = CommandError['kind'];

type CommandResult<T> = { status: 'ok'; data: T } | { status: 'error'; error: CommandError };

export function commandErrorMessage(error: CommandError): string {
  switch (error.kind) {
    case 'CoreUnavailable':
    case 'Core':
    case 'InvalidArgument':
    case 'NotAllowed':
    case 'Io':
    case 'Update':
    case 'Unsupported':
      return error.message;
    case 'Timeout':
      return platformMessages.t('error.timeout', { message: error.message });
    case 'Network':
      return platformMessages.t('error.network', { message: error.message });
    case 'Protocol':
      return platformMessages.t('error.protocol', { message: error.message });
    case 'Vps':
      return vpsErrorMessage(error.code, error.message);
    default:
      return unreachable(error);
  }
}

function vpsErrorMessage(code: Extract<CommandError, { kind: 'Vps' }>['code'], message: string): string {
  switch (code) {
    case 'sshMissing':
      return platformMessages.t('vps.code.sshMissing');
    case 'keyscanMissing':
      return platformMessages.t('vps.code.keyscanMissing');
    case 'invalidHost':
      return platformMessages.t('vps.code.invalidHost');
    case 'invalidArgs':
      return platformMessages.t('vps.code.invalidArgs', { message });
    case 'hostUnreachable':
      return platformMessages.t('vps.code.hostUnreachable', { message });
    case 'hostKeyUnknown':
      return platformMessages.t('vps.code.hostKeyUnknown');
    case 'hostKeyMismatch':
      return platformMessages.t('vps.code.hostKeyMismatch');
    case 'authFailed':
      return platformMessages.t('vps.code.authFailed');
    case 'sudoPasswordRequired':
      return platformMessages.t('vps.code.sudoPasswordRequired');
    case 'sudoMissing':
      return platformMessages.t('vps.code.sudoMissing');
    case 'curlMissing':
      return platformMessages.t('vps.code.curlMissing');
    case 'installerUnavailable':
      return platformMessages.t('vps.code.installerUnavailable', { message });
    case 'pairingTokenRejected':
      return platformMessages.t('vps.code.pairingTokenRejected');
    case 'tailscaleJoinFailed':
      return platformMessages.t('vps.code.tailscaleJoinFailed');
    case 'alreadyRunning':
      return platformMessages.t('vps.code.alreadyRunning');
    case 'cancelled':
      return platformMessages.t('vps.code.cancelled');
    case 'timeout':
      return platformMessages.t('vps.code.timeout', { message });
    case 'sshFailed':
      return platformMessages.t('vps.code.sshFailed', { message });
    case 'installFailed':
      return platformMessages.t('vps.code.installFailed', { message });
    case 'noHive5Server':
      return platformMessages.t('vps.code.noHive5Server', { message });
    case 'alreadySetUp':
      return platformMessages.t('vps.code.alreadySetUp');
    case 'setupTokenNotFound':
      return platformMessages.t('vps.code.setupTokenNotFound', { message });
    case 'severalServers':
      return platformMessages.t('vps.code.severalServers');
    case 'serverNotReady':
      return platformMessages.t('vps.code.serverNotReady', { message });
    case 'dockerMissing':
      return platformMessages.t('vps.code.dockerMissing');
    case 'tailscaleUnavailable':
      return platformMessages.t('vps.code.tailscaleUnavailable');
    case 'tailscaleHttpsDisabled':
      return platformMessages.t('vps.code.tailscaleHttpsDisabled');
    case 'tailscaleServeBusy':
      return platformMessages.t('vps.code.tailscaleServeBusy');
    case 'tailscaleServeFailed':
      return platformMessages.t('vps.code.tailscaleServeFailed', { message });
    default:
      return unreachable(code);
  }
}

function unreachable(error: never): string {
  return typeof error === 'string' ? platformMessages.t('error.unknown') : String((error as { message?: unknown }).message ?? platformMessages.t('error.unknown'));
}

export class PlatformCommandError extends Error {
  override name = 'PlatformCommandError';
  readonly error: CommandError;
  constructor(error: CommandError) {
    super(commandErrorMessage(error));
    this.error = error;
  }
  get kind(): CommandErrorKind {
    return this.error.kind;
  }
  get reason(): string | undefined {
    return this.error.kind === 'Core' ? (this.error.reason ?? undefined) : undefined;
  }
}

export class CoreUnavailableError extends PlatformCommandError {
  override name = 'CoreUnavailableError';
  constructor(message = platformMessages.t('error.coreUnavailable')) {
    super({ kind: 'CoreUnavailable', message });
  }
}

export async function run<T>(result: Promise<CommandResult<T>>): Promise<T> {
  const r = await result;
  if (r.status === 'ok') return r.data;
  const error: unknown = r.error;
  if (isCommandError(error)) throw new PlatformCommandError(error);
  throw new Error(typeof error === 'string' ? error : platformMessages.t('error.unexpected'));
}

function isCommandError(value: unknown): value is CommandError {
  return typeof value === 'object' && value !== null && typeof (value as { kind?: unknown }).kind === 'string' && typeof (value as { message?: unknown }).message === 'string';
}

let loaded: Promise<DesktopCommands> | null = null;

export function desktopCommands(): Promise<DesktopCommands> {
  loaded ??= import('./bindings').then((m) => m.commands);
  return loaded;
}
