import {
  agentRunNetwork,
  egressNetworkPolicy,
  type AgentEffectiveEgress,
  type AgentRunContext,
  type AgentRunEvent,
  type Attachment,
  type EgressNetworkPolicy,
  type Id,
  type Project,
  type ProjectRepo,
  type RunAgentOptions,
  type RunStatus,
  type TokenUsage,
  isUuid,
} from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';
import type { Localizable } from '../../../../sdk.ts';
import type { PromptInput } from '../../prompt.ts';
import * as repo from '../../repo.ts';
import { planRunRepo } from '../../repo-routing.ts';
import { isUnattendedStart } from '../../runner-choice.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../../runner.ts';
import type { AgentDetails } from '../../types.ts';
import type { RunGuardSpec } from '../../guards.ts';
import type { WorkspaceInfo } from '../../workspace.ts';
import type { RunGates } from '../gates.ts';
import type { RunTools } from '../tools.ts';

export type RunOptions = RunAgentOptions & { context: AgentRunContext };
export type StoredRun = NonNullable<Awaited<ReturnType<typeof repo.getRun>>>;
export type FinalizeOut = { status: RunStatus; result: string | null; error: string | null; usage: TokenUsage | null; providerSessionId?: string | null; interrupted?: 'restart' };

export interface BackendRun {
  live: LiveRun;
  agent: AgentDetails;
  options: RunOptions;
  io: RunIO;
}

export interface RunBackendDeps extends Pick<RunManagerDeps, 'ctx' | 'approvals' | 'tokens' | 'stopRules' | 'reviews' | 'egress'> {
  gates: Pick<RunGates, 'approvalRequester' | 'permissionMode'>;
  tools: Pick<RunTools, 'build'>;
  deviceRuns: Set<Id>;
  closing(): boolean;
  finalize(live: LiveRun, agent: AgentDetails, io: RunIO, out: FinalizeOut, options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }): Promise<void>;
  notify(userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }): Promise<void>;
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
  deviceRoute(agent: AgentDetails, options: RunOptions, live: LiveRun, io: RunIO): Promise<{ project: Project | null; repo: ProjectRepo | null; note: string | null }>;
  promptInput(agent: AgentDetails, options: RunOptions, workspace: WorkspaceInfo, tools: ToolDefinition[], runId: Id): Promise<PromptInput>;
  resumeSession(agent: AgentDetails, options: RunOptions, runner: string): Promise<string | null>;
  guards(agent: AgentDetails, options: { prompt: string; context: AgentRunContext }): Promise<RunGuardSpec>;
  drainQueue(deviceId: Id): void;
  startIfDeviceOnline(runId: Id): void;
}

export const EGRESS_DEVICE_TOO_OLD =
  'The agent network is restricted to an allowlist (Settings → Agent network), but the device has an older Hive5 Core version that cannot enforce it. Update the Hive5 app on the device.';

function egressNotEnforced(why: string): string {
  return `Network: not restricted. Agents are limited to an allowlist by default (Settings → Agent network), but ${why}. Update it, or save the setting to require the restriction.`;
}
export const EGRESS_DEFAULT_DEVICE_OLD = egressNotEnforced('the Hive5 app on the device is too old to enforce it and keep Hive5 tools reachable');

export interface RunEgress {
  network: EgressNetworkPolicy;
  byDefault: boolean;
}

export function egressNote(network: EgressNetworkPolicy): string {
  const own = network.allow.length;
  const list = network.includeDefaults ? `the default list${own ? ` and ${own} more ${own === 1 ? 'entry' : 'entries'}` : ''}` : `${own} ${own === 1 ? 'entry' : 'entries'}`;
  return `Network: only the allowlist (${list}; Settings → Agent network). Other connections are blocked.`;
}

const FORCED_NETWORK_NOTE = 'Network: restricted to the allowlist, because a schedule, webhook or event started this run (automatic starts always run with the network restriction).';

function agentNetworkNote(eff: AgentEffectiveEgress, applied: boolean): string | null {
  if (eff.downgraded === 'full_access_not_permitted')
    return 'Network: this agent asks for full network access, which the organization no longer permits (Settings → Agent network); the run uses the org and project allowlist.';
  if (eff.downgraded === 'extra_domains_not_permitted')
    return 'Network: this agent has its own extra domains, which the organization no longer permits (Settings → Agent network); the run uses the org and project allowlist.';
  if (eff.access === 'full') return 'Network: not restricted (the agent\'s "Full access" setting).';
  if (eff.access === 'none' && applied) return "Network: none (the agent's setting): only the model provider's API and Hive5 tools.";
  if (eff.access === 'allowlist_plus' && applied && eff.extraDomains.length)
    return `Network: the allowlist plus the agent's own ${eff.extraDomains.length === 1 ? 'domain' : `${eff.extraDomains.length} domains`} (${eff.extraDomains.slice(0, 5).join(', ')}${eff.extraDomains.length > 5 ? ', …' : ''}).`;
  return null;
}

function runAttachmentsOf(options: Pick<RunAgentOptions, 'attachments'> & { context: AgentRunContext }): Attachment[] {
  return options.attachments ?? options.context.attachments ?? [];
}

function inlinedIds(options: { context: AgentRunContext }): Id[] {
  const ids = options.context.inlinedAttachmentIds;
  return Array.isArray(ids) ? ids.filter((x): x is Id => typeof x === 'string') : [];
}

export function pendingAttachments(options: Pick<RunAgentOptions, 'attachments'> & { context: AgentRunContext }): Attachment[] {
  const skip = new Set(inlinedIds(options));
  return runAttachmentsOf(options).filter((a) => !skip.has(a.id));
}

export async function egressFor(
  d: Pick<RunBackendDeps, 'ctx' | 'egress'>,
  agent: AgentDetails,
  options: { context: AgentRunContext },
  mcpUrls: string[] = [],
  onDevice = false,
): Promise<RunEgress | null> {
  const egress = d.egress;
  const forced = onDevice && isUnattendedStart(options.context);
  if (!egress) {
    const defaults = { restricted: true, restrictedBy: null, entries: [], includeDefaults: true, allow: [], unmatchedRemovals: [] };
    return forced ? { network: egressNetworkPolicy(defaults, mcpUrls)!, byDefault: false } : null;
  }
  const ctxProject = options.context.projectId;
  const projectId = isUuid(ctxProject) ? ctxProject : ((await planRunRepo(d.ctx, agent.orgId, options.context).catch(() => null))?.project.id ?? null);
  const eff = await egress.effectiveForAgent(agent.orgId, projectId, agent);
  if (forced && !eff.restricted) return { network: egressNetworkPolicy({ ...eff, restricted: true, includeDefaults: true }, mcpUrls)!, byDefault: false };
  const network = egressNetworkPolicy(eff, mcpUrls);
  return network ? { network, byDefault: forced ? false : eff.restrictedBy === 'default' } : null;
}

export async function recordNetwork(
  d: Pick<RunBackendDeps, 'ctx' | 'egress'>,
  runId: Id,
  agent: AgentDetails,
  options: { context: AgentRunContext },
  applied: boolean,
  emit: (e: AgentRunEvent) => void,
  onDevice = false,
): Promise<void> {
  const egress = d.egress;
  if (!egress) return;
  const ctx = d.ctx;
  try {
    const ctxProject = options.context.projectId;
    const projectId = isUuid(ctxProject) ? ctxProject : ((await planRunRepo(ctx, agent.orgId, options.context).catch(() => null))?.project.id ?? null);
    const eff = await egress.effectiveForAgent(agent.orgId, projectId, agent);
    const forced = applied && onDevice && isUnattendedStart(options.context);
    const note = forced && (!eff.restricted || eff.access === 'full') ? FORCED_NETWORK_NOTE : agentNetworkNote(eff, applied);
    if (note) emit({ type: 'thinking', text: note });
    await repo.updateRun(ctx.db, runId, { network: agentRunNetwork(eff, applied, forced) });
  } catch (err) {
    ctx.log.warn({ err, runId }, 'could not record the network of a run');
  }
}
