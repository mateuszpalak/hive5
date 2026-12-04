import { z } from 'zod';
import type { RunReviewLine } from './code-review-view.ts';
import {
  AGENT_INVOCATION_MODES,
  DEFAULT_AGENT_INVOCATION_POLICY,
  RUN_TRIGGER_KINDS,
  type AgentInvocationMode,
  type AgentInvocationPolicy,
  type AgentPermissionMode,
  type Id,
  type IsoDate,
  type RunProvenance,
  type RunStatus,
  type RunTriggerKind,
} from './domain.ts';
import type { ServerMessage } from './server-messages.ts';

/**
 * Agent additions of v3: run provenance and safeguards (PLAN §15.1 p.3), guard hooks (p.4),
 * per-turn usage and cost (p.8), readable activity rows (p.13).
 */

// ---------------------------------------------------------------------------------------------
// Run provenance (p.3b): shared by agent runs, workflow runs and automation runs
// ---------------------------------------------------------------------------------------------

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

/**
 * Build a provenance record. `onBehalfOfOwner` is derived, never trusted from the caller:
 * - user: only when the person IS the owner (agent owner / automation owner / workflow starter)
 * - schedule / workflow: the owner's own trusted trigger → true
 * - webhook / event: external or third-party input → false
 * - agent: inherits from the parent run (`parentOnBehalfOfOwner`, default false)
 */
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

/** Runs without provenance (recorded before v3) keep their v2 behaviour. */
export function provenanceHasOwnerAuthority(p: RunProvenance | null | undefined): boolean {
  return p ? p.onBehalfOfOwner : true;
}

/** Short description for run lists ("Started by: Webhook"). */
export function describeProvenance(p: RunProvenance | null | undefined, names: { actor?: string; source?: string } = {}): string {
  if (!p) return 'Unknown cause';
  const base = RUN_TRIGGER_LABELS[p.kind];
  const who = names.actor ?? names.source;
  return who ? `${base}: ${who}` : base;
}

// ---------------------------------------------------------------------------------------------
// Invocation policy (p.3c)
// ---------------------------------------------------------------------------------------------

export const AGENT_INVOCATION_MODE_LABELS: Record<AgentInvocationMode, string> = {
  owner: 'Owner only',
  allowlist: 'Selected people',
  channel_members: 'All channel members',
  nobody: 'Nobody (workflows and automations only)',
};

/** what an agent may do without asking (agent page, profile cards) */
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
  /** the caller is a member of the channel where the agent was mentioned */
  callerIsChannelMember: boolean;
  /** agent is disabled with `!off` */
  disabled?: boolean;
}

/** May `callerId` start the agent from chat? The owner always may (unless the agent is off). */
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

/** Only the owner (or an org admin) may use `!stop`, `!reset`, `!off`. */
export function canUseOwnerCommands(opts: { callerId: Id; ownerId: Id | null; callerIsAdmin: boolean }): boolean {
  return opts.callerIsAdmin || (opts.ownerId !== null && opts.callerId === opts.ownerId);
}

// ---------------------------------------------------------------------------------------------
// Guard hooks (p.4): Claude Agent SDK hooks configuration
// ---------------------------------------------------------------------------------------------

export interface AgentGuardSettings {
  /** Stop with unfinished TODOs sends the agent back to work (max `maxPerPrompt` times) */
  todoContinuation: { enabled: boolean; maxPerPrompt: number };
  /** the turn cannot end without a reply in chat (chat-triggered runs) */
  replyGuard: boolean;
  /** after context compaction re-inject task, criteria and TODOs */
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

/** run event emitted when a guard intervened (shown in the activity view) */
export type AgentGuardKind = 'todo_continuation' | 'reply_guard' | 'compact_reinject';

// ---------------------------------------------------------------------------------------------
// Per-turn usage and cost (p.8)
// ---------------------------------------------------------------------------------------------

/** One agent turn's token use and cost (a run has ≥1 turns: steer / guard continuations add more). */
export interface AgentTurnUsage {
  id: Id;
  runId: Id;
  agentId: Id;
  orgId: Id;
  /** whose account paid (executor when handed off, otherwise the acting user) */
  userId: Id;
  /** 1-based turn number inside the run */
  turn: number;
  provider: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** USD reported by the provider (null when unknown: subscription without cost data) */
  costUsd: number | null;
  durationMs: number | null;
  /** trigger kind of the run (aggregations by cause) */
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
  /** sum of known costs */
  costUsd: number;
  /** some turns had no cost data (the sum is a lower bound) */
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

export function sumUsage(rows: Iterable<Pick<AgentTurnUsage, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'costUsd'>>): UsageTotals {
  const t = { ...EMPTY_USAGE_TOTALS };
  for (const r of rows) {
    t.turns++;
    t.inputTokens += r.inputTokens;
    t.outputTokens += r.outputTokens;
    t.cacheReadTokens += r.cacheReadTokens;
    t.cacheWriteTokens += r.cacheWriteTokens;
    if (r.costUsd === null) t.costPartial = true;
    else t.costUsd += r.costUsd;
  }
  t.costUsd = Math.round(t.costUsd * 1e6) / 1e6;
  return t;
}

/** GET usage views (per agent / per run / dashboard sum) */
export interface UsageReport {
  totals: UsageTotals;
  /** per day (UTC, YYYY-MM-DD), oldest first */
  perDay: { day: string; totals: UsageTotals }[];
  /** per agent (agent view: one entry; dashboard: top agents) */
  perAgent: { agentId: Id; name: string; totals: UsageTotals }[];
  /** PLQ-414: per payer: whose Claude limit the turns used (most first) */
  perUser: { userId: Id; name: string; totals: UsageTotals }[];
  from: IsoDate;
  to: IsoDate;
}

// ---------------------------------------------------------------------------------------------
// Readable agent activity (p.13)
// ---------------------------------------------------------------------------------------------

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

/** the verb of one row: "Decided automatically" for a call an autonomy level allowed (PLQ-430) */
export function activityVerbLabel(row: { verb: AgentActivityVerb; detail?: { autonomy?: 'auto' | 'full' } | null }): string {
  return row.verb === 'allowed' && row.detail?.autonomy ? 'Decided automatically' : AGENT_ACTIVITY_VERB_LABELS[row.verb];
}

/** running → ok | error; `blocked` = waiting for a human (approval) */
export type AgentActivityStatus = 'running' | 'ok' | 'error' | 'blocked';

/**
 * Rows of the same `collapsedKind` that follow each other are folded into one ("Read 6
 * files"). Errors are never collapsed.
 */
export type AgentActivityCollapsedKind = 'read' | 'search' | null;

export interface AgentActivityRow {
  /** stable id (tool_use id or `<runId>:<seq>`); rows are updated in place */
  id: string;
  runId: Id;
  verb: AgentActivityVerb;
  /** what was acted on: path, command, URL, tool name … (null for thought / reply) */
  object: string | null;
  /** short result: "+12 −3", "2 errors", "14 results" */
  outcome: string | null;
  /**
   * PLQ-490 (D42): `object` / `outcome` as a message key when the server wrote the words (not a path,
   * command or agent text). `object` / `outcome` stay English (logic, older clients); the web shows
   * the key in the reader's language.
   */
  objectI18n?: ServerMessage;
  outcomeI18n?: ServerMessage;
  status: AgentActivityStatus;
  collapsedKind: AgentActivityCollapsedKind;
  /** pointer to the raw events (the "raw log" toggle) */
  rawRef: { fromSeq: number; toSeq: number | null; toolUseId?: string };
  /** structured extras (diff stats, exit code, test counts) */
  detail?: {
    added?: number;
    removed?: number;
    exitCode?: number;
    passed?: number;
    failed?: number;
    count?: number;
    /** `asked` / `allowed`: the tool row the permission request is about (shown right before it) */ forRowId?: string;
    /** `allowed`: the permission rule that allowed the call (PLQ-428) */
    ruleId?: string;
    /** `allowed` by an autonomy level, not a rule (PLQ-430) */
    autonomy?: 'auto' | 'full';
  };
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
}

/**
 * Idea W1: the run behind an agent's chat reply in one line: "5 steps · Files, Terminal · 12 s".
 * Computed from the activity rows (no storage of its own): by the server for many runs at once
 * (`GET /api/agents/runs/summaries`) and by the web client from live `agent.activity.row` updates.
 */
export interface AgentWorkTool {
  /** `files`, `terminal`, … or `tool:<name>` for other tools (MCP servers, skills) */
  key: string;
  label: string;
  /** steps that used it */
  count: number;
}

export interface AgentRunWorkSummary {
  runId: Id;
  status: RunStatus;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  /** activity rows without the final reply */
  steps: number;
  errors: number;
  /** deduplicated, in order of first use */
  tools: AgentWorkTool[];
  /** the step in progress (waiting for a decision, else running) */
  current: AgentActivityRow | null;
  /** the only step when `steps === 1`: the line shows it instead of "1 step" */
  single: AgentActivityRow | null;
  /** PLQ-542 (D52): the run is a code review: its models and findings count (chat card) */
  review?: RunReviewLine | null;
  /**
   * PLQ-607 (D11, PLQ-604 b1): the viewer is not a participant of the run: only its status and
   * time ("Worked 12 s"), no steps, tools or rows (`steps` 0, `tools` empty)
   */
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

/** The tool family a step used (`null` for thoughts, replies, approvals, guards and errors). */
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
  // "github: create_issue" → github; "skill: review" → Skill; a bare tool name stays as it is
  const server = /^([^:\s]+):\s/.exec(object)?.[1];
  if (server === 'skill') return { key: 'tool:skill', label: 'Skill' };
  const name = server ?? (object || 'tool');
  return { key: `tool:${name}`, label: name };
}

export function summarizeActivity(rows: readonly AgentActivityRow[], run: { id: Id; status: RunStatus; startedAt: IsoDate; finishedAt: IsoDate | null }): AgentRunWorkSummary {
  // "Allowed by a rule" annotates the tool step after it (PLQ-428), it is not a step of its own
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

// ---------------------------------------------------------------------------------------------
// Services shared with other modules (p.4, p.8)
// ---------------------------------------------------------------------------------------------

/**
 * Guard hooks of one run (p.4), decided by the server, handed to every runtime: the in-process
 * Agent SDK (`ProviderSessionOptions.guards`), hive5-core (`AgentSessionSpec.guards`) and devices
 * (`RunnerJob.guards`). Older runtimes ignore it.
 */
export interface RunGuardSpec {
  todoContinuation: { enabled: boolean; maxPerPrompt: number };
  /** chat-invoked run: the turn must end with a reply */
  replyGuard: boolean;
  /** re-injected after compaction (task, acceptance criteria; the hook adds the TODO state) */
  reinject: { enabled: boolean; context: string };
}

export interface UsageFilter {
  orgId: Id;
  agentId?: Id;
  runId?: Id;
  /** only turns paid by this user (dashboard "mine") */
  userId?: Id;
  from: Date;
  to: Date;
}

/**
 * `ctx.services.agents.usage`: for the dashboard and other modules. Visibility is the caller's
 * job (owner / admin / payer).
 */
export interface AgentsUsageService {
  report(filter: UsageFilter, opts?: { topAgents?: number }): Promise<UsageReport>;
  totals(filter: UsageFilter): Promise<UsageTotals>;
  runUsage(runId: Id): Promise<{ totals: UsageTotals; turns: AgentTurnUsage[] }>;
  /** dashboard sum: the viewer's turns, or the whole org for admins */
  dashboard(input: { orgId: Id; userId: Id; isAdmin: boolean; now?: Date }): Promise<{ today: UsageTotals; last7Days: UsageTotals; scope: 'mine' | 'org' }>;
}
