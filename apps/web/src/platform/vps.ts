import { runnerInstallArgsSchema, type RunnerInstallArgs } from '@hive/contracts';
import type { UnlistenFn } from '@tauri-apps/api/event';
import { z } from 'zod';
import type {
  TailscaleStatus_Serialize,
  VpsErrorCode as NativeVpsErrorCode,
  VpsHostKey as NativeVpsHostKey,
  VpsInstallArgs_Deserialize,
  VpsInstallResult as NativeVpsInstallResult,
  VpsProbe as NativeVpsProbe,
  VpsServerInstallArgs_Deserialize,
  VpsServerInstallResult as NativeVpsServerInstallResult,
} from './bindings';
import { desktopCommands, PlatformCommandError, run, type DesktopCommands } from './commands';
import { platformMessages } from './messages';

export const VPS_ERROR_CODES = [
  'sshMissing',
  'keyscanMissing',
  'invalidHost',
  'invalidArgs',
  'hostUnreachable',
  'hostKeyUnknown',
  'hostKeyMismatch',
  'authFailed',
  'sudoPasswordRequired',
  'sudoMissing',
  'curlMissing',
  'installerUnavailable',
  'pairingTokenRejected',
  'tailscaleJoinFailed',
  'alreadyRunning',
  'cancelled',
  'timeout',
  'sshFailed',
  'installFailed',
  'noHive5Server',
  'alreadySetUp',
  'setupTokenNotFound',
  'severalServers',
  'serverNotReady',
  'dockerMissing',
  'tailscaleUnavailable',
  'tailscaleHttpsDisabled',
  'tailscaleServeBusy',
  'tailscaleServeFailed',
] as const;
export const vpsErrorCodeSchema = z.enum(VPS_ERROR_CODES);
export type VpsErrorCode = z.infer<typeof vpsErrorCodeSchema>;

const peerSchema = z.object({
  name: z.string(),
  dnsName: z.string().nullable(),
  ips: z.array(z.string()),
  os: z.string(),
  online: z.boolean(),
  tags: z.array(z.string()),
});

export const tailscaleStatusSchema = z.object({
  installed: z.boolean(),
  running: z.boolean(),
  loggedIn: z.boolean(),
  backendState: z.string().nullable(),
  tailnet: z.string().nullable(),
  magicDnsSuffix: z.string().nullable(),
  selfNode: peerSchema.nullable(),
  peers: z.array(peerSchema),
  detail: z.string().nullable(),
});

const fingerprint = z.string().regex(/^SHA256:[A-Za-z0-9+/]{43}$/);

export const vpsHostKeySchema = z.object({ keyType: z.string().min(1), fingerprint });

export const vpsLoginCheckSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('notChecked') }),
  z.object({ state: z.literal('ok') }),
  z.object({ state: z.literal('failed'), code: vpsErrorCodeSchema, message: z.string() }),
]);

export const vpsProbeSchema = z.object({
  target: z.string(),
  hostPattern: z.string(),
  keys: z.array(vpsHostKeySchema).min(1),
  trusted: z.boolean(),
  trustedByUserFile: z.boolean(),
  keyChanged: z.boolean(),
  login: vpsLoginCheckSchema,
});

export const vpsInstallResultSchema = z.object({ installId: z.string(), tail: z.array(z.string()) });

export const VPS_INSTALL_STEPS = ['connect', 'check', 'download', 'tailscale', 'runner', 'server', 'publish', 'done'] as const;

export const vpsInstallEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('step'), installId: z.string(), step: z.enum(VPS_INSTALL_STEPS) }),
  z.object({ type: z.literal('line'), installId: z.string(), stream: z.enum(['stdout', 'stderr']), text: z.string() }),
]);

export const vpsInstallArgsSchema = runnerInstallArgsSchema.extend({ installDeps: z.boolean().optional() });

export const vpsServerInstallArgsSchema = z
  .object({
    publicUrl: z
      .string()
      .max(300)
      .regex(/^https:\/\/[^\s/?#@]+\/?$/)
      .optional(),
    installDocker: z.boolean().optional(),
  })
  .strict();

export const vpsServerInstallResultSchema = z.object({ installId: z.string(), serverUrl: z.string().regex(/^https:\/\/[^\s/?#@]+$/), tail: z.array(z.string()) });

export const vpsHostSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(?!-)[A-Za-z0-9._@:[\]-]+$/);

export const setupTokenDirSchema = z
  .string()
  .max(255)
  .regex(/^\/[A-Za-z0-9/._+@-]*$/)
  .refine((d) => !d.split('/').includes('..'));

export const sshSetupTokenSchema = z.string().regex(/^hive_setup_[A-Za-z0-9_-]{22,189}$/);

export type TailscaleStatus = z.infer<typeof tailscaleStatusSchema>;
export type TailscalePeer = TailscaleStatus['peers'][number];
export type VpsHostKey = z.infer<typeof vpsHostKeySchema>;
export type VpsLoginCheck = z.infer<typeof vpsLoginCheckSchema>;
export type VpsProbe = z.infer<typeof vpsProbeSchema>;
export type VpsInstallArgs = RunnerInstallArgs & { installDeps?: boolean };
export type VpsInstallResult = z.infer<typeof vpsInstallResultSchema>;
export type VpsInstallEvent = z.infer<typeof vpsInstallEventSchema>;
export type VpsInstallStep = (typeof VPS_INSTALL_STEPS)[number];
export type VpsServerInstallArgs = z.infer<typeof vpsServerInstallArgsSchema>;
export type VpsServerInstallResult = z.infer<typeof vpsServerInstallResultSchema>;

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameShapes: [
  Same<VpsErrorCode, NativeVpsErrorCode>,
  Same<TailscaleStatus, TailscaleStatus_Serialize>,
  Same<VpsHostKey, NativeVpsHostKey>,
  Same<VpsProbe, NativeVpsProbe>,
  Same<VpsInstallResult, NativeVpsInstallResult>,
  Same<VpsServerInstallResult, NativeVpsServerInstallResult>,
  Same<Required<VpsServerInstallArgs>, Required<{ [K in keyof VpsServerInstallArgs_Deserialize]: Exclude<VpsServerInstallArgs_Deserialize[K], null> }>>,
  Same<Required<VpsInstallArgs>, Required<{ [K in keyof VpsInstallArgs_Deserialize]: Exclude<VpsInstallArgs_Deserialize[K], null> }>>,
] = [true, true, true, true, true, true, true, true];
void sameShapes;

export function vpsErrorCode(error: unknown): VpsErrorCode | undefined {
  return error instanceof PlatformCommandError && error.error.kind === 'Vps' ? error.error.code : undefined;
}

type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;
type VpsCommand = 'tailscaleStatus' | 'vpsProbe' | 'vpsTrustHost' | 'vpsInstallRunner' | 'vpsInstallCancel' | 'vpsReadSetupToken' | 'vpsInstallServer';

const defaultListen: Listen = async (event, handler) => (await import('@tauri-apps/api/event')).listen(event, (e) => handler(e.payload as never));

export const VPS_INSTALL_EVENT = 'vps://install';

function parseReply<T>(schema: z.ZodType<T>, value: unknown, command: string): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  throw new PlatformCommandError({ kind: 'Protocol', message: `${command}: ${parsed.error.issues[0]?.message ?? 'unexpected reply'}` });
}

function invalidArgument(message: string): PlatformCommandError {
  return new PlatformCommandError({ kind: 'InvalidArgument', message });
}

export class PlatformVps {
  readonly available: boolean;
  readonly #commands: LoadCommands;
  readonly #listen: Listen;

  constructor(available: boolean, deps: { commands?: LoadCommands; listen?: Listen } = {}) {
    this.available = available;
    this.#commands = deps.commands ?? desktopCommands;
    this.#listen = deps.listen ?? defaultListen;
  }

  async #call(name: VpsCommand, ...args: unknown[]): Promise<unknown> {
    if (!this.available) {
      const message = platformMessages.t(name === 'vpsReadSetupToken' ? 'vps.readSetupTokenUnavailable' : 'error.vpsUnavailable');
      throw new PlatformCommandError({ kind: 'Unsupported', message });
    }
    const fn = (await this.#commands())[name] as ((...a: unknown[]) => Promise<never>) | undefined;
    if (!fn) throw new Error(platformMessages.t('error.noCommand', { name }));
    return run<unknown>(fn(...args));
  }

  async tailscaleStatus(): Promise<TailscaleStatus> {
    return parseReply(tailscaleStatusSchema, await this.#call('tailscaleStatus'), 'tailscaleStatus');
  }

  async probe(host: string): Promise<VpsProbe> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    return parseReply(vpsProbeSchema, await this.#call('vpsProbe', host), 'vpsProbe');
  }

  async trustHost(host: string, keyFingerprint: string): Promise<VpsHostKey> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    if (!fingerprint.safeParse(keyFingerprint).success) throw invalidArgument(platformMessages.t('vps.invalidFingerprint'));
    return parseReply(vpsHostKeySchema, await this.#call('vpsTrustHost', host, keyFingerprint), 'vpsTrustHost');
  }

  async installRunner(host: string, installId: string, args: VpsInstallArgs): Promise<VpsInstallResult> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    const parsed = vpsInstallArgsSchema.safeParse(args);
    if (!parsed.success) throw new PlatformCommandError({ kind: 'Vps', code: 'invalidArgs', message: parsed.error.issues[0]?.message ?? 'invalid' });
    const wire: VpsInstallArgs_Deserialize = parsed.data;
    return parseReply(vpsInstallResultSchema, await this.#call('vpsInstallRunner', host, installId, wire), 'vpsInstallRunner');
  }

  async installServer(host: string, installId: string, args: VpsServerInstallArgs): Promise<VpsServerInstallResult> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    const parsed = vpsServerInstallArgsSchema.safeParse(args);
    if (!parsed.success) throw new PlatformCommandError({ kind: 'Vps', code: 'invalidArgs', message: parsed.error.issues[0]?.message ?? 'invalid' });
    const wire: VpsServerInstallArgs_Deserialize = parsed.data;
    return parseReply(vpsServerInstallResultSchema, await this.#call('vpsInstallServer', host, installId, wire), 'vpsInstallServer');
  }

  async cancelInstall(installId: string): Promise<boolean> {
    return parseReply(z.boolean(), await this.#call('vpsInstallCancel', installId), 'vpsInstallCancel');
  }

  async readSetupToken(host: string, dir?: string | null): Promise<string> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    const wantDir = dir?.trim() || null;
    if (wantDir !== null && !setupTokenDirSchema.safeParse(wantDir).success)
      throw new PlatformCommandError({ kind: 'Vps', code: 'invalidArgs', message: 'the install directory must be an absolute path' });
    const reply = await this.#call('vpsReadSetupToken', host, wantDir);
    const parsed = sshSetupTokenSchema.safeParse(reply);
    if (!parsed.success) throw new PlatformCommandError({ kind: 'Protocol', message: 'vpsReadSetupToken: unexpected reply' });
    return parsed.data;
  }

  onInstallEvent(handler: (event: VpsInstallEvent) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen<unknown>(VPS_INSTALL_EVENT, (payload) => {
      const parsed = vpsInstallEventSchema.safeParse(payload);
      if (parsed.success) handler(parsed.data);
    });
  }
}
