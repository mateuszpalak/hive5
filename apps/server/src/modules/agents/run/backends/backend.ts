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
  type RunInput,
  type RunStatus,
  type TokenUsage,
} from '@hive/contracts';
import type { Hive5CoreClient } from '@hive/hive5-core-client';
import type { ToolDefinition } from '@hive/plugin-sdk';
import type { Localizable } from '../../../../sdk.ts';
import type { PromptInput } from '../../prompt.ts';
import * as repo from '../../repo.ts';
import { isUuid, planRunRepo } from '../../repo-routing.ts';
import { isUnattendedStart, runnerBlockedError } from '../../runner-choice.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../../runner.ts';
import type { AgentDetails } from '../../types.ts';
import type { RunGuardSpec } from '../../guards.ts';
import type { WorkspaceInfo } from '../../workspace.ts';
import { providerLabel } from '../parking.ts';
import type { RunGates } from '../gates.ts';
import type { RunTools } from '../tools.ts';

export type RunOptions = RunAgentOptions & { context: AgentRunContext };
export type StoredRun = NonNullable<Awaited<ReturnType<typeof repo.getRun>>>;
export type FinalizeOut = { status: RunStatus; result: string | null; error: string | null; usage: TokenUsage | null; providerSessionId?: string | null; interrupted?: 'restart' };
export type CoreRunEntry = { sessionId: string | null; client: Hive5CoreClient };

export type RunBackendKind = 'sdk' | 'core' | 'device';

export interface BackendRun {
  live: LiveRun;
  agent: AgentDetails;
  options: RunOptions;
  io: RunIO;
  client: Hive5CoreClient | null;
}

export interface RunBackend {
  execute(run: BackendRun): Promise<void>;
}

export type BackendChoice = { kind: RunBackendKind; client: Hive5CoreClient | null } | { kind: 'blocked'; error: string };

export interface RunBackendDeps extends Pick<RunManagerDeps, 'ctx' | 'providers' | 'approvals' | 'workspaces' | 'core' | 'runtime' | 'tokens' | 'stopRules' | 'reviews' | 'egress'> {
  gates: Pick<RunGates, 'approvalRequester' | 'planTools' | 'permissionMode' | 'submitPlan' | 'refusal'>;
  tools: Pick<RunTools, 'build' | 'remember'>;
  coreRuns: Map<Id, CoreRunEntry>;
  deviceRuns: Set<Id>;
  setCwd(runId: Id, cwd: string): void;
  finalize(live: LiveRun, agent: AgentDetails, io: RunIO, out: FinalizeOut, options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }): Promise<void>;
  notify(userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }): Promise<void>;
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
  workspace(agent: AgentDetails, options: RunOptions, opts?: { perUser?: boolean; live?: LiveRun; io?: RunIO }): Promise<WorkspaceInfo>;
  deviceRoute(agent: AgentDetails, options: RunOptions, live: LiveRun, io: RunIO): Promise<{ project: Project | null; repo: ProjectRepo | null; note: string | null }>;
  promptInput(agent: AgentDetails, options: RunOptions, workspace: WorkspaceInfo, skills: { name: string; description: string }[], tools: ToolDefinition[], runId: Id): Promise<PromptInput>;
  resumeSession(agent: AgentDetails, options: RunOptions, runner: string): Promise<string | null>;
  guards(agent: AgentDetails, options: { prompt: string; context: AgentRunContext }): Promise<RunGuardSpec>;
  drainQueue(deviceId: Id): void;
}

export class RunError extends Error {
  override name = 'RunError';
}

export const CORE_UNAVAILABLE = 'Hive5 Core (the agent runtime on the server) is unavailable; try again in a moment.';

export function coreSupportsProvider(features: readonly string[], provider: string | null | undefined): boolean {
  return !provider || provider === 'claude' || features.includes(provider);
}

export async function chooseServerBackend(
  d: Pick<RunBackendDeps, 'core' | 'runtime'>,
  serverAgents: boolean,
  agent: AgentDetails,
  options: RunOptions,
  queue: Parameters<typeof runnerBlockedError>[1],
): Promise<BackendChoice> {
  if (!serverAgents) return { kind: 'blocked', error: runnerBlockedError('server_disabled', queue) };
  const mode = d.runtime ?? 'sdk';
  if (mode !== 'sdk' && d.core && !options.cwd) {
    const client = await d.core.ready();
    if (client && !coreSupportsProvider(client.hello.features, agent.provider)) return { kind: 'sdk', client: null };
    if (client) return { kind: 'core', client };
    if (mode === 'core') return { kind: 'blocked', error: CORE_UNAVAILABLE };
  }
  return { kind: 'sdk', client: null };
}

export function noAccountError(account: { error?: string | null }, live: LiveRun, options: RunOptions, provider: string): string {
  return account.error && account.error !== 'Soon'
    ? account.error
    : `${live.executorUserId === options.actingUserId ? 'The person starting the agent' : 'The executor'} has no connected ${providerLabel(provider)} account; connect it in Settings → AI accounts.`;
}

export const EGRESS_CORE_TOO_OLD =
  'The agent network is restricted to an allowlist (Settings → Agent network), but Hive5 Core on the server is too old to enforce it. Update Hive5 Core; the run does not start without the restriction.';
export const EGRESS_SDK_UNSUPPORTED =
  'The agent network is restricted to an allowlist (Settings → Agent network), which only Hive5 Core can enforce, and this run would use the built-in runtime. Start Hive5 Core on the server; the run does not start without the restriction.';
export const EGRESS_DEVICE_TOO_OLD =
  'The agent network is restricted to an allowlist (Settings → Agent network), but the device has an older Hive5 Core version that cannot enforce it. Update the Hive5 app on the device or move the run to the server.';

function egressNotEnforced(why: string): string {
  return `Network: not restricted. Agents are limited to an allowlist by default (Settings → Agent network), but ${why}. Update it, or save the setting to require the restriction.`;
}
export const EGRESS_DEFAULT_SDK = egressNotEnforced('this run uses the built-in runtime, which cannot enforce it (Hive5 Core can)');
export const EGRESS_DEFAULT_CORE_OLD = egressNotEnforced('Hive5 Core on the server is too old to enforce it and keep Hive5 tools reachable');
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

export function withSuffix(prompt: string, suffix: string | undefined | null): string {
  return suffix ? `${prompt}\n\n${suffix}` : prompt;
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

export async function attachmentInput(
  d: Pick<RunBackendDeps, 'ctx'>,
  runId: Id,
  options: RunOptions,
  workspaceDir: string,
  supportsImages: boolean,
  emit: (e: AgentRunEvent) => void,
): Promise<RunInput | null> {
  const attachments = pendingAttachments(options);
  if (!attachments.length) return null;
  const files = d.ctx.services.optional('files');
  if (!files) {
    emit({ type: 'thinking', text: `Attachments unavailable (no files module): ${attachments.map((a) => a.name).join(', ')}` });
    return null;
  }
  const input = await files.prepareRunInput({ attachments, runId, workspaceDir, supportsImages, skipIds: inlinedIds(options) });
  for (const sk of input.skipped) emit({ type: 'thinking', text: `Attachment ${sk.name} is unavailable (${sk.reason === 'not_found' ? 'deleted' : 'no working directory'})` });
  return input;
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
