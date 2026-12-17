import type { UnlistenFn } from '@tauri-apps/api/event';
import { z } from 'zod';
import { SETUP_TOKEN_PREFIX } from '@hive/contracts';
import type { LocalServerStatus_Serialize } from './bindings';
import { desktopCommands, PlatformCommandError, run, type DesktopCommands } from './commands';
import { platformMessages } from './messages';

const port = z.number().int().min(1).max(65535);
const url = z.string().regex(/^http:\/\/127\.0\.0\.1:\d+$/);

export const nativeLocalServerStatusSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('dockerMissing') }),
  z.object({ state: z.literal('composeMissing') }),
  z.object({ state: z.literal('dockerNotRunning'), detail: z.string().nullable() }),
  z.object({ state: z.literal('notSetUp') }),
  z.object({ state: z.literal('stopped'), port }),
  z.object({ state: z.literal('starting'), url, port }),
  z.object({ state: z.literal('running'), url, port }),
  z.object({ state: z.literal('unhealthy'), url, port, detail: z.string().nullable() }),
  z.object({ state: z.literal('error'), message: z.string() }),
]);

export const LOCAL_SERVER_UNAVAILABLE = { state: 'unavailable' } as const;

export type NativeLocalServerStatus = z.infer<typeof nativeLocalServerStatusSchema>;
export type LocalServerStatus = NativeLocalServerStatus | typeof LOCAL_SERVER_UNAVAILABLE;
export type LocalServerState = LocalServerStatus['state'];

export const localServerSetupTokenSchema = z
  .string()
  .refine((t) => t.startsWith(SETUP_TOKEN_PREFIX) && t.length >= SETUP_TOKEN_PREFIX.length + 22 && t.length <= 200)
  .nullable();

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameShape: Same<NativeLocalServerStatus, LocalServerStatus_Serialize> = true;
void sameShape;

export const LOCAL_SERVER_PROGRESS_EVENT = 'local-server://progress';

const count = z.number().int().min(0).nullable();

export const localServerProgressSchema = z.object({
  step: z.enum(['checkingDocker', 'preparing', 'pullingImages', 'startingContainers', 'waitingForServer']),
  done: count,
  total: count,
});

export type LocalServerProgress = z.infer<typeof localServerProgressSchema>;
export type LocalServerStep = LocalServerProgress['step'];

type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;

const defaultListen: Listen = async (event, handler) => (await import('@tauri-apps/api/event')).listen(event, (e) => handler(e.payload as never));
type LocalServerCommand = 'localServerStatus' | 'localServerStart' | 'localServerStop' | 'localServerSetupToken';

function parseReply<T>(schema: z.ZodType<T>, value: unknown, command: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new PlatformCommandError({ kind: 'Protocol', message: `${command}: ${parsed.error.issues[0]?.message ?? 'unexpected reply'}` });
}

export class PlatformLocalServer {
  readonly available: boolean;
  readonly #commands: LoadCommands;
  readonly #listen: Listen;

  constructor(available: boolean, deps: { commands?: LoadCommands; listen?: Listen } = {}) {
    this.available = available;
    this.#commands = deps.commands ?? desktopCommands;
    this.#listen = deps.listen ?? defaultListen;
  }

  onProgress(handler: (progress: LocalServerProgress) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen<unknown>(LOCAL_SERVER_PROGRESS_EVENT, (payload) => {
      const parsed = localServerProgressSchema.safeParse(payload);
      if (parsed.success) handler(parsed.data);
    });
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

  status(): Promise<LocalServerStatus> {
    return this.#status('localServerStatus');
  }

  start(): Promise<LocalServerStatus> {
    return this.#status('localServerStart');
  }

  stop(): Promise<LocalServerStatus> {
    return this.#status('localServerStop');
  }

  async setupToken(): Promise<string | null> {
    if (!this.available) return null;
    return parseReply(localServerSetupTokenSchema, await this.#call('localServerSetupToken'), 'localServerSetupToken');
  }
}
