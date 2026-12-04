/**
 * PLQ-424: the contract between Hive5 (server, desktop) and the local Hive5 Core daemon.
 *
 * `server.hello` reports three things:
 * - `protocol`: the framing / handshake generation. A different value means the two cannot talk
 *   at all (the daemon refuses an unknown one with `protocol_mismatch`).
 * - `contractRevision`: the method / frame contract (`crates/hive5-core/src/protocol.rs`
 *   `CONTRACT_REVISION`, `crates/hive5-core/schema/hive5-core.schema.json`). Bumped only for an
 *   incompatible change; additive changes keep it and add a capability.
 * - `capabilities`: stable ids of what the daemon build understands.
 *
 * Daemons built before PLQ-424 report neither field: they count as revision 0 with unknown
 * capabilities. `CORE_MIN_CONTRACT_REVISION` is the oldest revision this client works with; raise
 * it when the client starts relying on something a newer revision introduced.
 */

export const CORE_PROTOCOL = 1;
export const CORE_CONTRACT_REVISION = 1;
export const CORE_MIN_CONTRACT_REVISION = 0;
/** revision a daemon reports when it says nothing (built before PLQ-424) */
export const CORE_LEGACY_CONTRACT_REVISION = 0;

/** Capability ids a daemon may announce (same list as `CAPABILITIES` in `crates/hive5-core/src/protocol.rs`). */
export const CORE_CAPABILITIES = [
  /** frames are described by `hive5-core.schema.json` */
  'json-schema',
  /** `session.update` (rename, labels) */
  'session-update',
  /** `AgentSessionSpec.guards` */
  'agent-guards',
  /** `AgentSessionSpec.settingSources` */
  'setting-sources',
  /** `AgentSessionSpec.pluginDirs` */
  'plugin-dirs',
  /** `herdr.*` methods */
  'herdr',
  /** `herdr.attach` / `herdr.input` / `herdr.resize` / `herdr.detach`: live view and typing (PLQ-470) */
  'herdr-live',
  /** `claude.sessions` / `claude.read` (PLQ-436) */
  'claude-sessions',
  /** `isolation.network` as an object: mode `direct` / `proxy` / `none` and the egress allowlist (PLQ-550) */
  'egress-proxy',
  /** `isolation.limits.cpuPercent`, cgroup v2 limits per session, `isolation.cgroup` in sessions and `server.status` (PLQ-552) */
  'cgroup-limits',
  /** bwrap sessions in network mode `proxy` / `none` have no host network (`proxy` through the egress bridge), a seccomp filter and a narrowed `/etc` (PLQ-551) */
  'sandbox-network',
  /** `isolation.sandbox: 'seatbelt'`: a macOS Seatbelt profile per session, network only through the egress proxy in `proxy` mode (PLQ-553) */
  'seatbelt',
  /** `isolation.network.mcpOrigins`: the session's own MCP servers stay reachable in `proxy` mode, also on loopback, LAN and tailnet addresses (PLQ-560) */
  'egress-mcp',
  /** `judge.run` and the runner's `judge.start`: one short tool-less model turn on the device user's login (PLQ-571) */
  'judge',
  /** `review.git`: result review snapshots, bounded diffs and the accepted commit in a repository on the device (PLQ-572) */
  'review-git',
  /** the runner's `provider.login.*`: the owner signs the device in to Claude from Hive5; credentials stay on the device (PLQ-589) */
  'provider-login',
  /** the runner's resume window: a parallel run's worktree stays for a same-session continuation; `run.release` ends it (PLQ-617) */
  'resume-window',
  /** the runner removes a DM / group DM run's session, scratch folder and worktree when its resume window ends (PLQ-595, D11) */
  'private-retention',
] as const;
export type CoreCapability = (typeof CORE_CAPABILITIES)[number];

const CAPABILITY_SET: ReadonlySet<string> = new Set(CORE_CAPABILITIES);
export function isCoreCapability(id: string): id is CoreCapability {
  return CAPABILITY_SET.has(id);
}

/** the contract fields of a `server.hello` result (optional: older daemons omit them) */
export interface AnnouncedCoreContract {
  protocol: number;
  version?: string | undefined;
  contractRevision?: number | undefined;
  capabilities?: readonly string[] | undefined;
}

export interface CoreContract {
  protocol: number;
  revision: number;
  /** null = the daemon does not report capabilities (older than PLQ-424): unknown, not "none" */
  capabilities: ReadonlySet<CoreCapability> | null;
}

export function readCoreContract(hello: AnnouncedCoreContract): CoreContract {
  const rev = hello.contractRevision;
  const revision = typeof rev === 'number' && Number.isInteger(rev) && rev >= 0 ? rev : CORE_LEGACY_CONTRACT_REVISION;
  const capabilities = Array.isArray(hello.capabilities) ? new Set(hello.capabilities.filter((c): c is CoreCapability => typeof c === 'string' && isCoreCapability(c))) : null;
  return { protocol: hello.protocol, revision, capabilities };
}

/** true / false, or null when the daemon does not say (older daemon) */
export function coreHas(contract: CoreContract | null, capability: CoreCapability): boolean | null {
  if (!contract?.capabilities) return null;
  return contract.capabilities.has(capability);
}

/**
 * Can this client talk to the daemon? `core-outdated` → "Hive5 Core needs an update";
 * `client-outdated` → the app (or server) must be updated.
 */
export type CoreCompatibility =
  | { status: 'ok' }
  | { status: 'core-outdated'; reason: 'protocol' | 'revision'; core: number; required: number }
  | { status: 'client-outdated'; reason: 'protocol' | 'revision'; core: number; client: number };

export interface CoreClientRequirements {
  protocol: number;
  revision: number;
  minRevision: number;
}

export const CORE_CLIENT_REQUIREMENTS: CoreClientRequirements = { protocol: CORE_PROTOCOL, revision: CORE_CONTRACT_REVISION, minRevision: CORE_MIN_CONTRACT_REVISION };

export function coreCompatibility(contract: Pick<CoreContract, 'protocol' | 'revision'>, client: CoreClientRequirements = CORE_CLIENT_REQUIREMENTS): CoreCompatibility {
  if (contract.protocol < client.protocol) return { status: 'core-outdated', reason: 'protocol', core: contract.protocol, required: client.protocol };
  if (contract.protocol > client.protocol) return { status: 'client-outdated', reason: 'protocol', core: contract.protocol, client: client.protocol };
  if (contract.revision < client.minRevision) return { status: 'core-outdated', reason: 'revision', core: contract.revision, required: client.minRevision };
  if (contract.revision > client.revision) return { status: 'client-outdated', reason: 'revision', core: contract.revision, client: client.revision };
  return { status: 'ok' };
}

/** One sentence for the UI (desktop: Settings → Device, the core status chip). */
export function coreCompatibilityMessage(c: CoreCompatibility, coreVersion?: string): string | null {
  const version = coreVersion ? ` ${coreVersion}` : '';
  switch (c.status) {
    case 'ok':
      return null;
    case 'core-outdated':
      return `Hive5 Core needs an update: the installed version${version} is older than this app needs.`;
    case 'client-outdated':
      return `The Hive5 app needs an update: Hive5 Core${version} is newer than this version supports.`;
  }
}
