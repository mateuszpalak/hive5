/**
 * `platform.vps`: install the Hive5 runner on a VPS over the system `ssh`, and the local Tailscale
 * client's view of the tailnet (PLQ-533, part of "Add VPS", PLQ-507).
 *
 * Only the desktop app has it (typed Rust commands `tailscale_status`, `vps_*` in
 * apps/desktop/src-tauri/src/vps.rs and tailscale.rs). In the browser and on mobile `available` is
 * false and every call rejects with `PlatformCommandError` of kind `Unsupported`.
 *
 * Flow: `probe(host)` shows the host key fingerprints; the user compares one with the VPS and
 * confirms it; `trustHost(host, fingerprint)` stores exactly that key; `probe(host)` again says
 * whether key login works; `installRunner(...)` runs the installer and streams progress to
 * `onInstallEvent`. Failures reject with `PlatformCommandError` whose `vpsCode` is one of
 * `VPS_ERROR_CODES` (e.g. `sudoPasswordRequired`: show the copy-paste command instead).
 *
 * Every reply and event is checked with zod before the UI sees it: another shape (an older or
 * newer app build) rejects with kind `Protocol` (events of another shape are dropped).
 */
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

/** `VpsErrorCode` of apps/desktop/src-tauri/src/error.rs: a closed set the UI branches on */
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
  // reading a server's setup token over SSH (PLQ-585)
  'noHive5Server',
  'alreadySetUp',
  'setupTokenNotFound',
  'severalServers',
  'serverNotReady',
  // installing the server over SSH (PLQ-588)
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
  /** the host key is not trusted yet: nothing was sent beyond the key scan */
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
  /** the app trusted another key for this host before: warn before trusting a new one */
  keyChanged: z.boolean(),
  login: vpsLoginCheckSchema,
});

export const vpsInstallResultSchema = z.object({ installId: z.string(), tail: z.array(z.string()) });

/** `server` and `publish` belong to the server install (PLQ-588), the others to a runner install */
export const VPS_INSTALL_STEPS = ['connect', 'check', 'download', 'tailscale', 'runner', 'server', 'publish', 'done'] as const;

/** payload of the `vps://install` event (`InstallEvent` in vps.rs) */
export const vpsInstallEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('step'), installId: z.string(), step: z.enum(VPS_INSTALL_STEPS) }),
  z.object({ type: z.literal('line'), installId: z.string(), stream: z.enum(['stdout', 'stderr']), text: z.string() }),
]);

/**
 * Runner install arguments from the server: `RunnerInstallArgs` of `POST /api/runners/install-command`
 * (PLQ-532, `packages/contracts/src/runner-install.ts`), plus the app's own `installDeps`
 * (runner.sh `--install-deps`, PLQ-584). Rust checks them again (`InstallPlan` in vps.rs) and
 * refuses plain `http://` to a public host.
 */
export const vpsInstallArgsSchema = runnerInstallArgsSchema.extend({ installDeps: z.boolean().optional() });

/**
 * PLQ-588: what "Set up on your own server (VPS)" installs over SSH. `publicUrl`: the server's own
 * `https://` address (the person's proxy in front of 127.0.0.1:3000); without it the server is
 * published on the tailnet with `tailscale serve`. `installDocker`: `server.sh --install-docker`,
 * only when the person ticked it (D64 d1). Rust checks them again (`ServerPlan` in server_ssh.rs).
 */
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

/** `[user@]host[:port]` as Rust accepts it (the Rust check is the one that counts) */
export const vpsHostSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(?!-)[A-Za-z0-9._@:[\]-]+$/);

/** `--dir` of `server.sh --print-setup-token`: an absolute path (the Rust check is the one that counts) */
export const setupTokenDirSchema = z
  .string()
  .max(255)
  .regex(/^\/[A-Za-z0-9/._+@-]*$/)
  .refine((d) => !d.split('/').includes('..'));

/** a setup token as the server accepts it (`hive_setup_` + 22-189 characters) */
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

// The schemas and the generated bindings describe the same shapes: drift fails typecheck here.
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

/** The VPS error code of a rejection from `platform.vps`, if it is one. */
export function vpsErrorCode(error: unknown): VpsErrorCode | undefined {
  return error instanceof PlatformCommandError && error.error.kind === 'Vps' ? error.error.code : undefined;
}

type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;
type VpsCommand = 'tailscaleStatus' | 'vpsProbe' | 'vpsTrustHost' | 'vpsInstallRunner' | 'vpsInstallCancel' | 'vpsReadSetupToken' | 'vpsInstallServer';

const defaultListen: Listen = async (event, handler) => (await import('@tauri-apps/api/event')).listen(event, (e) => handler(e.payload as never));

/** Tauri event the desktop app streams install progress on */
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

  /** Tailscale on this computer: installed, logged in, and the machines of the tailnet. */
  async tailscaleStatus(): Promise<TailscaleStatus> {
    return parseReply(tailscaleStatusSchema, await this.#call('tailscaleStatus'), 'tailscaleStatus');
  }

  /** Host key fingerprints of `host` (`[user@]host[:port]`), whether one is trusted, and (trusted only) whether key login works. */
  async probe(host: string): Promise<VpsProbe> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    return parseReply(vpsProbeSchema, await this.#call('vpsProbe', host), 'vpsProbe');
  }

  /** Trust the host key with this fingerprint (the one the user compared and confirmed). */
  async trustHost(host: string, keyFingerprint: string): Promise<VpsHostKey> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    if (!fingerprint.safeParse(keyFingerprint).success) throw invalidArgument(platformMessages.t('vps.invalidFingerprint'));
    return parseReply(vpsHostKeySchema, await this.#call('vpsTrustHost', host, keyFingerprint), 'vpsTrustHost');
  }

  /**
   * Install the runner on `host`. Subscribe with `onInstallEvent` first and filter by `installId`
   * (any id of letters, digits, `-` and `_`, e.g. `crypto.randomUUID()`). Resolves when the
   * installer finished (up to 20 minutes); `cancelInstall(installId)` stops it.
   */
  async installRunner(host: string, installId: string, args: VpsInstallArgs): Promise<VpsInstallResult> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    const parsed = vpsInstallArgsSchema.safeParse(args);
    if (!parsed.success) throw new PlatformCommandError({ kind: 'Vps', code: 'invalidArgs', message: parsed.error.issues[0]?.message ?? 'invalid' });
    const wire: VpsInstallArgs_Deserialize = parsed.data;
    return parseReply(vpsInstallResultSchema, await this.#call('vpsInstallRunner', host, installId, wire), 'vpsInstallRunner');
  }

  /**
   * PLQ-588 (D64): install the Hive5 server on `host` (its key trusted with `trustHost` first) with
   * the app's own `server.sh` and `compose.yml`, published at `args.publicUrl` or on the tailnet.
   * Progress goes to `onInstallEvent` like a runner install; `cancelInstall(installId)` stops it.
   * Resolves with the address to connect to. No secret is passed either way: read the setup token
   * afterwards with `readSetupToken`.
   */
  async installServer(host: string, installId: string, args: VpsServerInstallArgs): Promise<VpsServerInstallResult> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    const parsed = vpsServerInstallArgsSchema.safeParse(args);
    if (!parsed.success) throw new PlatformCommandError({ kind: 'Vps', code: 'invalidArgs', message: parsed.error.issues[0]?.message ?? 'invalid' });
    const wire: VpsServerInstallArgs_Deserialize = parsed.data;
    return parseReply(vpsServerInstallResultSchema, await this.#call('vpsInstallServer', host, installId, wire), 'vpsInstallServer');
  }

  /** Cancel a running install; false when it is not running (any more). */
  async cancelInstall(installId: string): Promise<boolean> {
    return parseReply(z.boolean(), await this.#call('vpsInstallCancel', installId), 'vpsInstallCancel');
  }

  /**
   * PLQ-585: the one-time setup token of the Hive5 server on `host` (its key trusted with
   * `trustHost` first), read over SSH with the fixed `server.sh --print-setup-token`. `dir` names
   * the install directory when the host runs several servers. Only while the server still needs
   * its first admin (else `alreadySetUp`). The token is for the first-admin form only: never show
   * it, copy it or log it.
   */
  async readSetupToken(host: string, dir?: string | null): Promise<string> {
    if (!vpsHostSchema.safeParse(host).success) throw invalidArgument(platformMessages.t('vps.invalidHost'));
    const wantDir = dir?.trim() || null;
    if (wantDir !== null && !setupTokenDirSchema.safeParse(wantDir).success)
      throw new PlatformCommandError({ kind: 'Vps', code: 'invalidArgs', message: 'the install directory must be an absolute path' });
    const reply = await this.#call('vpsReadSetupToken', host, wantDir);
    const parsed = sshSetupTokenSchema.safeParse(reply);
    // never echo the reply: it may be a token of another shape
    if (!parsed.success) throw new PlatformCommandError({ kind: 'Protocol', message: 'vpsReadSetupToken: unexpected reply' });
    return parsed.data;
  }

  /** Progress of installs (steps and output lines, secrets already masked). */
  onInstallEvent(handler: (event: VpsInstallEvent) => void): Promise<UnlistenFn> {
    if (!this.available) return Promise.resolve(() => {});
    return this.#listen<unknown>(VPS_INSTALL_EVENT, (payload) => {
      const parsed = vpsInstallEventSchema.safeParse(payload);
      if (parsed.success) handler(parsed.data);
    });
  }
}
