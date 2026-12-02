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
import type { UnlistenFn } from '@tauri-apps/api/event';
import { z } from 'zod';
import type {
  TailscaleStatus_Serialize,
  VpsErrorCode as NativeVpsErrorCode,
  VpsHostKey as NativeVpsHostKey,
  VpsInstallArgs_Deserialize,
  VpsInstallResult as NativeVpsInstallResult,
  VpsProbe as NativeVpsProbe,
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
  'pairingTokenRejected',
  'alreadyRunning',
  'cancelled',
  'timeout',
  'sshFailed',
  'installFailed',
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

export const VPS_INSTALL_STEPS = ['connect', 'check', 'download', 'tailscale', 'runner', 'done'] as const;

/** payload of the `vps://install` event (`InstallEvent` in vps.rs) */
export const vpsInstallEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('step'), installId: z.string(), step: z.enum(VPS_INSTALL_STEPS) }),
  z.object({ type: z.literal('line'), installId: z.string(), stream: z.enum(['stdout', 'stderr']), text: z.string() }),
]);

/**
 * Runner install arguments from the server, checked like Rust checks them (`InstallPlan` in
 * vps.rs). TODO(PLQ-532): align with the runner-install contract in `packages/contracts`.
 */
export const vpsInstallArgsSchema = z
  .object({
    serverUrl: z
      .string()
      .max(300)
      // https, or http to a tailnet address (100.64.0.0/10, fd7a:115c:a1e0::/48, *.ts.net)
      .regex(/^(https:\/\/[^\s]+|http:\/\/(100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}|\[fd7a:115c:a1e0:[0-9a-f:]*\]|[a-z0-9.-]+\.ts\.net)([:/][^\s]*)?)$/i),
    pairingToken: z.string().regex(/^hive_rpt_[A-Za-z0-9_-]{16,190}$/),
    name: z
      .string()
      .max(64)
      .regex(/^[A-Za-z0-9._][A-Za-z0-9._ -]*$/)
      .optional(),
    tailscaleAuthKey: z
      .string()
      .regex(/^tskey-auth-[A-Za-z0-9_-]{8,200}$/)
      .optional(),
  })
  .strict();

/** `[user@]host[:port]` as Rust accepts it (the Rust check is the one that counts) */
export const vpsHostSchema = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(?!-)[A-Za-z0-9._@:[\]-]+$/);

export type TailscaleStatus = z.infer<typeof tailscaleStatusSchema>;
export type TailscalePeer = TailscaleStatus['peers'][number];
export type VpsHostKey = z.infer<typeof vpsHostKeySchema>;
export type VpsLoginCheck = z.infer<typeof vpsLoginCheckSchema>;
export type VpsProbe = z.infer<typeof vpsProbeSchema>;
export type VpsInstallArgs = z.infer<typeof vpsInstallArgsSchema>;
export type VpsInstallResult = z.infer<typeof vpsInstallResultSchema>;
export type VpsInstallEvent = z.infer<typeof vpsInstallEventSchema>;
export type VpsInstallStep = (typeof VPS_INSTALL_STEPS)[number];

// The schemas and the generated bindings describe the same shapes: drift fails typecheck here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameShapes: [
  Same<VpsErrorCode, NativeVpsErrorCode>,
  Same<TailscaleStatus, TailscaleStatus_Serialize>,
  Same<VpsHostKey, NativeVpsHostKey>,
  Same<VpsProbe, NativeVpsProbe>,
  Same<VpsInstallResult, NativeVpsInstallResult>,
  Same<Required<VpsInstallArgs>, Required<{ [K in keyof VpsInstallArgs_Deserialize]: Exclude<VpsInstallArgs_Deserialize[K], null> }>>,
] = [true, true, true, true, true, true];
void sameShapes;

/** The VPS error code of a rejection from `platform.vps`, if it is one. */
export function vpsErrorCode(error: unknown): VpsErrorCode | undefined {
  return error instanceof PlatformCommandError && error.error.kind === 'Vps' ? error.error.code : undefined;
}

type LoadCommands = () => Promise<Partial<DesktopCommands>>;
type Listen = <T>(event: string, handler: (payload: T) => void) => Promise<UnlistenFn>;
type VpsCommand = 'tailscaleStatus' | 'vpsProbe' | 'vpsTrustHost' | 'vpsInstallRunner' | 'vpsInstallCancel';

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
    if (!this.available) throw new PlatformCommandError({ kind: 'Unsupported', message: platformMessages.t('error.vpsUnavailable') });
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

  /** Cancel a running install; false when it is not running (any more). */
  async cancelInstall(installId: string): Promise<boolean> {
    return parseReply(z.boolean(), await this.#call('vpsInstallCancel', installId), 'vpsInstallCancel');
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
