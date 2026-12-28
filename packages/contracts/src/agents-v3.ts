import { z } from 'zod';
import type { RunReviewLine } from './code-review-view.ts';
import { AGENT_INVOCATION_MODES, DEFAULT_AGENT_INVOCATION_POLICY, type AgentInvocationMode, type AgentInvocationPolicy, type AgentPermissionMode } from './agents.ts';
import { RUN_TRIGGER_KINDS, type RunProvenance, type RunStatus, type RunTriggerKind } from './runs.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { ServerMessage } from './server-messages.ts';
import type { WorkflowRunFacts } from './factory-results.ts';

export const runProvenanceSchema = z.object({
  kind: z.enum(RUN_TRIGGER_KINDS),
  actorId: z.string().uuid().optional(),
  sourceId: z.string().min(1).max(300).optional(),
  onBehalfOfOwner: z.boolean(),
});

export const RUN_TRIGGER_LABELS: Record<RunTriggerKind, string> = {
  user: 'Person',
  schedule: 'Schedule',
  webhook: 'Webhook',
  event: 'Event',
  agent: 'Another agent',
  workflow: 'Workflow',
};

export function makeProvenance(kind: RunTriggerKind, opts: { actorId?: Id; sourceId?: string; ownerId?: Id | null; parentOnBehalfOfOwner?: boolean } = {}): RunProvenance {
  let onBehalfOfOwner: boolean;
  switch (kind) {
    case 'user':
      onBehalfOfOwner = Boolean(opts.actorId && opts.ownerId && opts.actorId === opts.ownerId);
      break;
    case 'schedule':
    case 'workflow':
      onBehalfOfOwner = true;
      break;
    case 'webhook':
    case 'event':
      onBehalfOfOwner = false;
      break;
    case 'agent':
      onBehalfOfOwner = opts.parentOnBehalfOfOwner ?? false;
      break;
  }
  return {
    kind,
    ...(opts.actorId ? { actorId: opts.actorId } : {}),
    ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
    onBehalfOfOwner,
  };
}

export function provenanceHasOwnerAuthority(p: RunProvenance | null | undefined): boolean {
  return p ? p.onBehalfOfOwner : true;
}

export function describeProvenance(p: RunProvenance | null | undefined, names: { actor?: string; source?: string } = {}): string {
  if (!p) return 'Unknown cause';
  const base = RUN_TRIGGER_LABELS[p.kind];
  const who = names.actor ?? names.source;
  return who ? `${base}: ${who}` : base;
}

export const AGENT_INVOCATION_MODE_LABELS: Record<AgentInvocationMode, string> = {
  owner: 'Owner only',
  allowlist: 'Selected people',
  channel_members: 'All channel members',
  nobody: 'Nobody (workflows and automations only)',
};

export const AGENT_PERMISSION_LABELS: Record<AgentPermissionMode, { label: string; description: string }> = {
  read_only: { label: 'Read only', description: 'Reads and analyses, changes nothing.' },
  ask_first: { label: 'Ask first', description: 'Changes (files, commands, tasks) need your approval.' },
  full: { label: 'Full access', description: 'Works on its own in its workspace.' },
};

export const agentInvocationPolicySchema = z.object({
  mode: z.enum(AGENT_INVOCATION_MODES),
  allowlist: z.array(z.string().uuid()).max(500).default([]),
});

export interface InvocationCheck {
  policy?: AgentInvocationPolicy | null;
  ownerId: Id | null;
  callerId: Id;
  callerIsChannelMember: boolean;
  disabled?: boolean;
}

export function canInvokeAgent(check: InvocationCheck): boolean {
  if (check.disabled) return false;
  const policy = check.policy ?? DEFAULT_AGENT_INVOCATION_POLICY;
  const isOwner = check.ownerId !== null && check.callerId === check.ownerId;
  switch (policy.mode) {
    case 'nobody':
      return false;
    case 'owner':
      return isOwner;
    case 'allowlist':
      return isOwner || policy.allowlist.includes(check.callerId);
    case 'channel_members':
      return isOwner || check.callerIsChannelMember;
  }
}

export function canUseOwnerCommands(opts: { callerId: Id; ownerId: Id | null; callerIsAdmin: boolean }): boolean {
  return opts.callerIsAdmin || (opts.ownerId !== null && opts.callerId === opts.ownerId);
}

export interface AgentGuardSettings {
  todoContinuation: { enabled: boolean; maxPerPrompt: number };
  replyGuard: boolean;
  reinjectAfterCompact: boolean;
}

export const DEFAULT_AGENT_GUARDS: AgentGuardSettings = {
  todoContinuation: { enabled: true, maxPerPrompt: 3 },
  replyGuard: true,
  reinjectAfterCompact: true,
};

export const agentGuardSettingsSchema = z.object({
  todoContinuation: z.object({ enabled: z.boolean(), maxPerPrompt: z.number().int().min(0).max(10) }).default(DEFAULT_AGENT_GUARDS.todoContinuation),
  replyGuard: z.boolean().default(true),
  reinjectAfterCompact: z.boolean().default(true),
});

export type AgentGuardKind = 'todo_continuation' | 'reply_guard' | 'compact_reinject';

export interface AgentTurnUsage {
  id: Id;
  runId: Id;
  agentId: Id;
  orgId: Id;
  userId: Id;
  turn: number;
  provider: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  durationMs: number | null;
  trigger: RunTriggerKind | null;
  workflowRunId: Id | null;
  createdAt: IsoDate;
}

export interface UsageTotals {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costPartial: boolean;
}

export const EMPTY_USAGE_TOTALS: UsageTotals = {
  turns: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: 0,
  costPartial: false,
};

export interface UsageReport {
  totals: UsageTotals;
  perDay: { day: string; totals: UsageTotals }[];
  perAgent: { agentId: Id; name: string; totals: UsageTotals }[];
  perUser: { userId: Id; name: string; totals: UsageTotals }[];
  from: IsoDate;
  to: IsoDate;
}

export type AgentActivityVerb =
  'read' | 'searched' | 'edited' | 'created' | 'deleted' | 'ran' | 'tested' | 'fetched' | 'called' | 'delegated' | 'asked' | 'allowed' | 'replied' | 'thought' | 'guarded' | 'failed';

export const AGENT_ACTIVITY_VERB_LABELS: Record<AgentActivityVerb, string> = {
  read: 'Read',
  searched: 'Searched',
  edited: 'Edited',
  created: 'Created',
  deleted: 'Deleted',
  ran: 'Ran',
  tested: 'Ran tests',
  fetched: 'Fetched',
  called: 'Used a tool',
  delegated: 'Delegated',
  asked: 'Asked for approval',
  allowed: 'Allowed by a rule',
  replied: 'Replied',
  thought: 'Thought it through',
  guarded: 'Safety brake',
  failed: 'Error',
};

export type AgentActivityStatus = 'running' | 'ok' | 'error' | 'blocked';

export type AgentActivityCollapsedKind = 'read' | 'search' | null;

export interface AgentActivityRow {
  id: string;
  runId: Id;
  verb: AgentActivityVerb;
  object: string | null;
  outcome: string | null;
  objectI18n?: ServerMessage;
  outcomeI18n?: ServerMessage;
  status: AgentActivityStatus;
  collapsedKind: AgentActivityCollapsedKind;
  rawRef: { fromSeq: number; toSeq: number | null; toolUseId?: string };
  detail?: {
    added?: number;
    removed?: number;
    exitCode?: number;
    passed?: number;
    failed?: number;
    count?: number;
    forRowId?: string;
    ruleId?: string;
    autonomy?: 'auto' | 'full';
  };
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
}

export interface AgentWorkTool {
  key: string;
  label: string;
  count: number;
}

export interface AgentRunWorkSummary {
  runId: Id;
  status: RunStatus;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  steps: number;
  errors: number;
  tools: AgentWorkTool[];
  current: AgentActivityRow | null;
  single: AgentActivityRow | null;
  review?: RunReviewLine | null;
  private?: boolean;
}

const WORK_TOOL_LABELS: Record<string, string> = {
  files: 'Files',
  search: 'Search',
  terminal: 'Terminal',
  tests: 'Tests',
  web: 'Internet',
  subagent: 'Subagent',
  knowledge: 'Knowledge',
  tasks: 'Tasks',
  memory: 'Memory',
  canvas: 'Channel document',
  code: 'Code',
};

export function activityTool(row: Pick<AgentActivityRow, 'verb' | 'object'>): { key: string; label: string } | null {
  const object = row.object ?? '';
  const known = (key: string) => ({ key, label: WORK_TOOL_LABELS[key]! });
  switch (row.verb) {
    case 'thought':
    case 'replied':
    case 'asked':
    case 'allowed':
    case 'guarded':
    case 'failed':
      return null;
    case 'ran':
      return known('terminal');
    case 'tested':
      return known('tests');
    case 'fetched':
      return known('web');
    case 'delegated':
      return known('subagent');
    default:
      break;
  }
  if (/^(knowledge: |knowledge document$)/.test(object)) return known('knowledge');
  if (/^(task|task list)(: |$)/.test(object)) return known('tasks');
  if (object === 'memory') return known('memory');
  if (object === 'channel document') return known('canvas');
  if (/^(code: |file )/.test(object)) return known('code');
  if (row.verb === 'searched') return known('search');
  if (row.verb !== 'called') return known('files');
  const server = /^([^:\s]+):\s/.exec(object)?.[1];
  if (server === 'skill') return { key: 'tool:skill', label: 'Skill' };
  const name = server ?? (object || 'tool');
  return { key: `tool:${name}`, label: name };
}

export function summarizeActivity(rows: readonly AgentActivityRow[], run: { id: Id; status: RunStatus; startedAt: IsoDate; finishedAt: IsoDate | null }): AgentRunWorkSummary {
  const steps = rows.filter((r) => r.verb !== 'replied' && r.verb !== 'allowed');
  const tools = new Map<string, AgentWorkTool>();
  for (const r of steps) {
    const t = activityTool(r);
    if (!t) continue;
    const seen = tools.get(t.key);
    if (seen) seen.count += 1;
    else tools.set(t.key, { ...t, count: 1 });
  }
  const current = steps.findLast((r) => r.status === 'blocked') ?? steps.findLast((r) => r.status === 'running') ?? null;
  return {
    runId: run.id,
    status: run.status,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    steps: steps.length,
    errors: steps.filter((r) => r.status === 'error').length,
    tools: [...tools.values()],
    current,
    single: steps.length === 1 ? steps[0]! : null,
  };
}

export interface RunGuardSpec {
  todoContinuation: { enabled: boolean; maxPerPrompt: number };
  replyGuard: boolean;
  reinject: { enabled: boolean; context: string };
}

export interface UsageFilter {
  orgId: Id;
  agentId?: Id;
  runId?: Id;
  userId?: Id;
  from: Date;
  to: Date;
}

export interface TaskAgentWaiting {
  runId: Id;
  workflowRunId: Id | null;
  nodeId: string | null;
  reason: 'approval' | 'plan' | 'question' | null;
  title: string | null;
  mine: boolean;
  since: IsoDate;
}

export interface TaskAgentFacts {
  waiting: TaskAgentWaiting[];
  usage: UsageTotals;
  countedRuns: number;
  hiddenRuns: number;
}

export interface AgentsUsageService {
  report(filter: UsageFilter, opts?: { topAgents?: number }): Promise<UsageReport>;
  totals(filter: UsageFilter): Promise<UsageTotals>;
  runUsage(runId: Id): Promise<{ totals: UsageTotals; turns: AgentTurnUsage[] }>;
  dashboard(input: { orgId: Id; userId: Id; isAdmin: boolean; now?: Date }): Promise<{ today: UsageTotals; last7Days: UsageTotals; scope: 'mine' | 'org' }>;
  workflowRunFacts(orgId: Id, workflowRunIds: Id[]): Promise<Map<Id, WorkflowRunFacts>>;
  workflowRunsOnBranch(input: { orgId: Id; githubRepo: string; branch: string }): Promise<Id[]>;
  workflowRunBranches(input: { orgId: Id; workflowRunId: Id }): Promise<{ githubRepo: string; branch: string }[]>;
  stepsWaitingForPerson(orgId: Id, workflowRunIds: Id[]): Promise<{ workflowRunId: Id; nodeId: string }[]>;
  taskAgentFacts(input: { orgId: Id; viewerId: Id; workflowRunIds: Id[]; runIds: Id[] }): Promise<TaskAgentFacts>;
}
