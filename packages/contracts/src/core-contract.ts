export const CORE_PROTOCOL = 1;
export const CORE_CONTRACT_REVISION = 1;
export const CORE_MIN_CONTRACT_REVISION = 0;
export const CORE_LEGACY_CONTRACT_REVISION = 0;

export const CORE_CAPABILITIES = [
  'json-schema',
  'session-update',
  'agent-guards',
  'setting-sources',
  'plugin-dirs',
  'herdr',
  'herdr-live',
  'claude-sessions',
  'egress-proxy',
  'cgroup-limits',
  'sandbox-network',
  'seatbelt',
  'egress-mcp',
  'judge',
  'review-git',
  'provider-login',
  'resume-window',
  'private-retention',
  'runner-allowed-tools',
  'repo-clone',
  'runner-max-runs',
] as const;
export type CoreCapability = (typeof CORE_CAPABILITIES)[number];

const CAPABILITY_SET: ReadonlySet<string> = new Set(CORE_CAPABILITIES);
export function isCoreCapability(id: string): id is CoreCapability {
  return CAPABILITY_SET.has(id);
}

export interface AnnouncedCoreContract {
  protocol: number;
  version?: string | undefined;
  contractRevision?: number | undefined;
  capabilities?: readonly string[] | undefined;
}

export interface CoreContract {
  protocol: number;
  revision: number;
  capabilities: ReadonlySet<CoreCapability> | null;
}

export function readCoreContract(hello: AnnouncedCoreContract): CoreContract {
  const rev = hello.contractRevision;
  const revision = typeof rev === 'number' && Number.isInteger(rev) && rev >= 0 ? rev : CORE_LEGACY_CONTRACT_REVISION;
  const capabilities = Array.isArray(hello.capabilities) ? new Set(hello.capabilities.filter((c): c is CoreCapability => typeof c === 'string' && isCoreCapability(c))) : null;
  return { protocol: hello.protocol, revision, capabilities };
}

export function coreHas(contract: CoreContract | null, capability: CoreCapability): boolean | null {
  if (!contract?.capabilities) return null;
  return contract.capabilities.has(capability);
}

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
