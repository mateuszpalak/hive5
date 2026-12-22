import { z } from 'zod';

export const API_CONTRACT_REVISION = 1;

export const LEGACY_CONTRACT_REVISION = 0;

export const SERVER_CAPABILITIES = [
  'cors-methods',
  'dm-tabs',
  'herdr',
  'choice-cards',
  'limit-pause',
  'chain-brake',
  'chat-steer',
  'chat-approvals',
  'search-operators',
  'agent-learning',
  'sidebar-groups',
  'chat-appearance',
  'text-statuses',
  'permission-rules',
  'autonomy-levels',
  'stop-rules',
  'decisions',
  'plan-first',
  'claude-code-import',
  'herdr-live',
  'project-repos',
  'task-boards',
  'task-repos',
  'code-index-repos',
  'device-repo-paths',
  'linear-boards',
  'repo-webhooks',
  'permission-rules-repo',
  'task-board-choice',
  'org-invites',
  'worktree-cleanup',
  'workflow-draft',
  'tailscale',
  'runner-install-command',
  'orca-import',
  'egress-allowlist',
  'rex',
  'orca-export',
  'orca-live',
  'device-sandbox',
  'orca-handoff',
  'agent-network',
  'decide-and-report',
  'workflow-decide-and-report',
  'run-continue',
  'run-resume-window',
  'org-modules',
  'project-delete',
] as const;

export const serverCapabilitySchema = z.enum(SERVER_CAPABILITIES);
export type ServerCapability = z.infer<typeof serverCapabilitySchema>;

export const GATED_SERVER_CAPABILITIES = {} as const satisfies Partial<Record<ServerCapability, string>>;
export type GatedServerCapability = keyof typeof GATED_SERVER_CAPABILITIES;

const CAPABILITY_SET: ReadonlySet<string> = new Set(SERVER_CAPABILITIES);
export function isServerCapability(id: string): id is ServerCapability {
  return CAPABILITY_SET.has(id);
}

export interface ServerContractInfo {
  contractRevision: number;
  capabilities: ServerCapability[];
}

export function serverContractInfo(): ServerContractInfo {
  return { contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] };
}

export const supportContactSchema = z.object({
  url: z
    .string()
    .max(500)
    .regex(/^https?:\/\//i)
    .optional(),
  email: z.string().max(254).email().optional(),
});
export type SupportContact = z.infer<typeof supportContactSchema>;

export const serverHealthSchema = z.object({
  ok: z.boolean(),
  version: z.string().max(80).optional(),
  connections: z.number().int().nonnegative().optional(),
  contractRevision: z.number().int().nonnegative().optional(),
  capabilities: z.array(z.string().max(64)).max(200).optional(),
  support: supportContactSchema.optional().catch(undefined),
});
export type ServerHealth = z.infer<typeof serverHealthSchema>;

export interface AnnouncedContract {
  contractRevision?: number | undefined;
  capabilities?: readonly string[] | undefined;
}

export interface ServerContract {
  revision: number;
  capabilities: ReadonlySet<ServerCapability> | null;
}

export function readServerContract(announced: AnnouncedContract): ServerContract {
  const revision =
    typeof announced.contractRevision === 'number' && Number.isInteger(announced.contractRevision) && announced.contractRevision >= 0 ? announced.contractRevision : LEGACY_CONTRACT_REVISION;
  const caps = Array.isArray(announced.capabilities) ? new Set(announced.capabilities.filter((c): c is ServerCapability => typeof c === 'string' && isServerCapability(c))) : null;
  return { revision, capabilities: caps };
}

export function serverHas(contract: ServerContract | null, capability: ServerCapability): boolean | null {
  if (!contract?.capabilities) return null;
  return contract.capabilities.has(capability);
}

export type ContractCompatibility = { status: 'ok' } | { status: 'server-outdated'; server: number; required: number } | { status: 'client-outdated'; server: number; client: number };

export function contractCompatibility(serverRevision: number, clientRevision: number = API_CONTRACT_REVISION): ContractCompatibility {
  if (serverRevision < clientRevision) return { status: 'server-outdated', server: serverRevision, required: clientRevision };
  if (serverRevision > clientRevision) return { status: 'client-outdated', server: serverRevision, client: clientRevision };
  return { status: 'ok' };
}

export function missingCapabilities(contract: ServerContract): ServerCapability[] {
  const caps = contract.capabilities;
  if (!caps) return [];
  return SERVER_CAPABILITIES.filter((c) => !caps.has(c));
}
