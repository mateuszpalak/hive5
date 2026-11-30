/**
 * Typed access to the desktop app's Tauri commands (PLQ-423).
 *
 * `bindings.ts` is generated from the Rust command signatures (apps/desktop/src-tauri/src/commands.rs)
 * and is never edited by hand. Every command there resolves to `{ status: 'ok', data }` or
 * `{ status: 'error', error: CommandError }`; `run()` turns the error case into a thrown
 * `PlatformCommandError`, so callers keep using plain promises and branch on `error.kind`.
 *
 * The bindings module is loaded lazily: it imports `@tauri-apps/api/core`, which the browser build
 * should not pull in up front.
 */
import type { CommandError_Serialize, commands } from './bindings';
import { platformMessages } from './messages';

/** what a failed command rejects with (the serialized `CommandError` enum of error.rs) */
export type CommandError = CommandError_Serialize;
export type DesktopCommands = typeof commands;
export type CommandErrorKind = CommandError['kind'];

type CommandResult<T> = { status: 'ok'; data: T } | { status: 'error'; error: CommandError };

/** User-facing text of a command error (active language). Exhaustive: a new Rust variant fails typecheck here. */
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
    default:
      return unreachable(error);
  }
}

function unreachable(error: never): string {
  return String((error as { message?: unknown }).message ?? platformMessages.t('error.unknown'));
}

/** A desktop command failed; `error` is the typed `CommandError` from Rust. */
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
  /** the daemon's stable `data.reason` (only for `kind: 'Core'`) */
  get reason(): string | undefined {
    return this.error.kind === 'Core' ? (this.error.reason ?? undefined) : undefined;
  }
}

/** Hive5 Core is not available here (browser, mobile). */
export class CoreUnavailableError extends PlatformCommandError {
  override name = 'CoreUnavailableError';
  constructor(message = platformMessages.t('error.coreUnavailable')) {
    super({ kind: 'CoreUnavailable', message });
  }
}

/**
 * Unwrap a command result; command errors become `PlatformCommandError`. Tauri's own failures
 * (unknown command, badly typed argument, ACL denial) reject with a plain string, which the
 * generated runtime also reports as `status: 'error'` — those become a plain `Error`.
 */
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

/** The generated command accessors (loaded on first use). */
export function desktopCommands(): Promise<DesktopCommands> {
  loaded ??= import('./bindings').then((m) => m.commands);
  return loaded;
}
