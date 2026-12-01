/**
 * `platform.localServer`: a Hive5 server on this computer through Docker (PLQ-526), for the
 * first-run wizard's "Run on this computer" (PLQ-527).
 *
 * Only the desktop app has it (typed Rust commands `local_server_*`, apps/desktop/src-tauri/src/
 * local_server.rs). In the browser and on mobile `available` is false, `status()` / `start()` /
 * `stop()` resolve `{ state: 'unavailable' }` and `setupToken()` resolves null.
 *
 * Every reply is checked with zod before the UI sees it: a reply of another shape (an older or
 * newer app build) rejects with `PlatformCommandError` of kind `Protocol`. A command that fails
 * in Rust rejects with `PlatformCommandError` (`error.kind`, e.g. `Io` with docker's last error
 * lines, `Timeout`).
 */
import { z } from 'zod';
import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import type { LocalServerStatus_Serialize } from './bindings';
import { desktopCommands, PlatformCommandError, run, type DesktopCommands } from './commands';
import { platformMessages } from './messages';

const port = z.number().int().min(1).max(65535);
const url = z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/);

/** what the desktop app reports (`LocalServerStatus` in apps/desktop/src-tauri/src/ipc.rs) */
export const nativeLocalServerStatusSchema = z.discriminatedUnion('state', [
  /** no `docker` (or `podman`) CLI on this computer */
  z.object({ state: z.literal('dockerMissing') }),
  /** the CLI has no `compose` subcommand */
  z.object({ state: z.literal('composeMissing') }),
  /** Docker Desktop / OrbStack / Colima not started, or no permission to use it; `detail`: the CLI's last error line */
  z.object({ state: z.literal('dockerNotRunning'), detail: z.string().nullable() }),
  /** no local server was ever started from this app */
  z.object({ state: z.literal('notSetUp') }),
  /** set up, containers stopped (data kept) */
  z.object({ state: z.literal('stopped'), port }),
  /** a start is in progress or the healthcheck has not passed yet */
  z.object({ state: z.literal('starting'), url, port }),
  /** answers its healthcheck at `url` */
  z.object({ state: z.literal('running'), url, port }),
  /** containers exist but the server is not healthy (failing healthcheck, exited, restarting) */
  z.object({ state: z.literal('unhealthy'), url, port, detail: z.string().nullable() }),
  /** the state could not be determined */
  z.object({ state: z.literal('error'), message: z.string() }),
]);

/** `platform.localServer` outside the desktop app */
export const LOCAL_SERVER_UNAVAILABLE = { state: 'unavailable' } as const;

export type NativeLocalServerStatus = z.infer<typeof nativeLocalServerStatusSchema>;
/** Status of the local server; `unavailable` = not the desktop app (browser, mobile). */
export type LocalServerStatus = NativeLocalServerStatus | typeof LOCAL_SERVER_UNAVAILABLE;
export type LocalServerState = LocalServerStatus['state'];

/** the one-time setup token (`hive_setup_` + at least 22 characters, as the server checks it), or null */
export const localServerSetupTokenSchema = z
  .string()
  .refine((t) => t.startsWith(SETUP_TOKEN_PREFIX) && t.length >= SETUP_TOKEN_PREFIX.length + 22 && t.length <= 200)
  .nullable();

// The schema and the generated bindings describe the same shape: drift fails typecheck here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameShape: Same<NativeLocalServerStatus, LocalServerStatus_Serialize> = true;
void sameShape;

type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type LocalServerCommand = 'localServerStatus' | 'localServerStart' | 'localServerStop' | 'localServerSetupToken';

function parseReply<T>(schema: z.ZodType<T>, value: unknown, command: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new PlatformCommandError({ kind: 'Protocol', message: `${command}: ${parsed.error.issues[0]?.message ?? 'unexpected reply'}` });
}

export class PlatformLocalServer {
  readonly available: boolean;
  readonly #commands: LoadCommands;

  constructor(available: boolean, deps: { commands?: LoadCommands } = {}) {
    this.available = available;
    this.#commands = deps.commands ?? desktopCommands;
  }

  async #call(name: LocalServerCommand): Promise<unknown> {
    const fn = (await this.#commands())[name];
    if (!fn) throw new Error(platformMessages.t('error.noCommand', { name }));
    return run<unknown>(fn() as never);
  }

  async #status(name: 'localServerStatus' | 'localServerStart' | 'localServerStop'): Promise<LocalServerStatus> {
    if (!this.available) return LOCAL_SERVER_UNAVAILABLE;
    return parseReply(nativeLocalServerStatusSchema, await this.#call(name), name);
  }

  /** Docker present and running, set up, and the server's state. Cheap enough to poll every few seconds. */
  status(): Promise<LocalServerStatus> {
    return this.#status('localServerStatus');
  }

  /**
   * Start (first time: set up) the server: `.env` with fresh secrets and a free port on
   * 127.0.0.1, `docker compose pull` / `up -d`, then up to 4 minutes for the healthcheck. The
   * first start downloads the images and can take minutes; poll `status()` meanwhile (it says
   * `starting`). Resolves `running`, or `starting` / `unhealthy` when the healthcheck did not
   * pass in time, or `dockerMissing` / `composeMissing` / `dockerNotRunning`.
   */
  start(): Promise<LocalServerStatus> {
    return this.#status('localServerStart');
  }

  /** `docker compose stop`: the containers stop, the data stays. */
  stop(): Promise<LocalServerStatus> {
    return this.#status('localServerStop');
  }

  /** The setup token for creating the first admin, only while the server has no users yet; null otherwise. Never log it. */
  async setupToken(): Promise<string | null> {
    if (!this.available) return null;
    return parseReply(localServerSetupTokenSchema, await this.#call('localServerSetupToken'), 'localServerSetupToken');
  }
}
