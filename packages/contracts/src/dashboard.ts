import type { Id, IsoDate } from './primitives.ts';
import type { OrgRole } from './identity.ts';
import type { ProviderLimits } from './providers.ts';
import type { UsageTotals } from './agents-v3.ts';
import type { ServerLocale } from './server-messages.ts';
import type { Reminder } from './reminders.ts';

export type DashboardDecisionKind =
  | 'workflow_gate'
  | 'workflow_review'
  | 'workflow_blocked'
  | 'deploy_regression'
  | 'human_task'
  | 'tool_approval'
  | 'handoff'
  | 'mention'
  | 'dm'
  | 'instructions_proposal'
  | 'limit_pause'
  | 'chain_brake'
  | 'choice'
  | 'plan'
  | 'flow_budget'
  | 'pr_fix'
  | 'work_stream'
  | 'result_review';

export interface DashboardDecision {
  key: string;
  kind: DashboardDecisionKind;
  title: string;
  detail?: string;
  link: string;
  createdAt: IsoDate;
  projectId?: Id | null;
  ref: Record<string, string>;
  from?: string;
  blocks?: number;
}

export const MESSAGE_DECISION_KINDS: readonly DashboardDecisionKind[] = ['mention', 'dm'];

export function isWaitingDecision(d: Pick<DashboardDecision, 'kind'>): boolean {
  return !MESSAGE_DECISION_KINDS.includes(d.kind);
}

export function waitingDecisions<T extends Pick<DashboardDecision, 'kind'>>(decisions: readonly T[]): T[] {
  return decisions.filter(isWaitingDecision);
}

export const WAITING_GROUPS = ['decide', 'unblock', 'review', 'answer'] as const;
export type WaitingGroup = (typeof WAITING_GROUPS)[number];

const GROUP_OF_KIND: Readonly<Record<DashboardDecisionKind, WaitingGroup>> = {
  workflow_gate: 'decide',
  tool_approval: 'decide',
  plan: 'decide',
  handoff: 'decide',
  instructions_proposal: 'decide',
  work_stream: 'decide',
  workflow_blocked: 'unblock',
  human_task: 'unblock',
  limit_pause: 'unblock',
  chain_brake: 'unblock',
  flow_budget: 'unblock',
  workflow_review: 'review',
  pr_fix: 'review',
  result_review: 'review',
  deploy_regression: 'review',
  choice: 'answer',
  mention: 'answer',
  dm: 'answer',
};

type OrderedDecision = Pick<DashboardDecision, 'key' | 'kind' | 'createdAt' | 'blocks'>;

const NOTHING_WAITS_FOR: ReadonlySet<DashboardDecisionKind> = new Set(['instructions_proposal', 'deploy_regression', 'result_review']);

export function blockedWork(d: Pick<DashboardDecision, 'kind' | 'blocks'>): number {
  return d.blocks ?? (NOTHING_WAITS_FOR.has(d.kind) ? 0 : 1);
}

function mostBlockingThenOldest(a: OrderedDecision, b: OrderedDecision): number {
  return blockedWork(b) - blockedWork(a) || a.createdAt.localeCompare(b.createdAt) || a.key.localeCompare(b.key);
}

export function waitingByGroup<T extends OrderedDecision>(decisions: readonly T[]): { group: WaitingGroup; items: T[] }[] {
  const waiting = waitingDecisions(decisions).sort(mostBlockingThenOldest);
  return WAITING_GROUPS.map((group) => ({ group, items: waiting.filter((d) => GROUP_OF_KIND[d.kind] === group) }))
    .filter((g) => g.items.length > 0)
    .sort((a, b) => blockedWork(b.items[0]!) - blockedWork(a.items[0]!));
}

export function waitingInOrder<T extends OrderedDecision>(decisions: readonly T[]): T[] {
  return waitingByGroup(decisions).flatMap((g) => g.items);
}

export interface DashboardAgentItem {
  id: Id;
  name: string;
  status: 'working' | 'blocked';
  runId: Id | null;
}

export interface DashboardAutomationItem {
  id: Id;
  name: string;
  error: string | null;
  at: IsoDate | null;
}

export interface DashboardCounters {
  errors: { open: number; perDay: number[] } | null;
  tasks: { columns: { key: string; label: string }[]; mine: Record<string, number>; team: Record<string, number> } | null;
  reviews: { pullRequests: number; tasksInReview: number } | null;
  workflows: { running: number; blocked: number; failed: number } | null;
  agents: { working: number; blocked: number; items: DashboardAgentItem[] } | null;
  automations: { failing: number; items: DashboardAutomationItem[] } | null;
  devices: { online: number; total: number } | null;
  usage?: { today: UsageTotals; last7Days: UsageTotals; scope: 'mine' | 'org' } | null;
  reminders?: { due: number; next: IsoDate | null } | null;
  autoDecided?: { today: number; since: IsoDate } | null;
  agentDecisions?: { unreviewed: number; today: number; latestRunId: Id | null } | null;
}

export type DashboardActivityKind = 'deploy' | 'workflow_finished' | 'agent_finished' | 'artifact' | 'knowledge' | 'task_done' | 'handoff';

export interface DashboardActivityItem {
  key: string;
  kind: DashboardActivityKind;
  title: string;
  detail?: string;
  link: string;
  at: IsoDate;
  status?: 'succeeded' | 'failed' | 'cancelled' | 'info';
  projectId?: Id | null;
  recapSeenAt?: Record<Id, IsoDate>;
  askAgentId?: Record<Id, Id>;
}

export interface DashboardQuery {
  orgId: Id;
  userId: Id;
  role: OrgRole;
  projectId: Id | null;
  locale?: ServerLocale;
}

export interface DashboardOverview {
  counters?: Partial<DashboardCounters>;
  activity?: DashboardActivityItem[];
}

export interface DashboardContributor {
  id: string;
  decisions: ((query: DashboardQuery) => Promise<DashboardDecision[]>) | null;
  overview: ((query: DashboardQuery) => Promise<DashboardOverview>) | null;
}

export interface DashboardService {
  register(contributor: DashboardContributor): void;
}

export interface DashboardData {
  decisions: DashboardDecision[];
  counters: DashboardCounters;
  activity: DashboardActivityItem[];
  limits: ProviderLimits | null;
  teamLimits: { visible: number; available: number | null } | null;
  unavailable: string[];
  generatedAt: IsoDate;
}

export type DashboardWidgetId = 'ask' | 'decisions' | 'counters' | 'recap' | 'limits' | 'activity' | 'agents' | 'reminders' | 'usage';

export const DASHBOARD_WIDGETS: { id: DashboardWidgetId; label: string }[] = [
  { id: 'ask', label: 'Ask an agent' },
  { id: 'decisions', label: 'Waiting for you' },
  { id: 'agents', label: 'Agents working now' },
  { id: 'reminders', label: 'Reminders' },
  { id: 'recap', label: 'Since you left' },
  { id: 'counters', label: 'Counters and status' },
  { id: 'activity', label: 'Recent activity' },
  { id: 'usage', label: 'Agent cost' },
  { id: 'limits', label: 'My Claude limits' },
];

export interface DashboardSettings {
  widgets?: { id: string; visible: boolean }[];
  recapSeenAt?: Record<Id, IsoDate>;
  askAgentId?: Record<Id, Id>;
}

export interface ConversationMessage {
  id: Id;
  threadId: Id | null;
  author: { kind: 'user' | 'agent' | 'system'; id: Id | null; name: string };
  body: string;
  createdAt: IsoDate;
  replyCount: number;
}

export interface ConversationResponse {
  channel: { id: Id; name: string; kind: string; projectId: Id | null };
  threadId: Id | null;
  canWrite: boolean;
  messages: ConversationMessage[];
  draft: string;
}

export interface RemindersWidgetResponse {
  due: Reminder[];
  upcoming: Reminder[];
  source: 'service' | 'mirror';
}

export interface AgentUsageRow {
  agentId: Id;
  name: string;
  totals: UsageTotals;
}

export interface UsagePeriod {
  totals: UsageTotals;
  perAgent: AgentUsageRow[];
}

export interface DashboardUsageResponse {
  scope: 'mine' | 'org';
  source: 'service' | 'turns' | 'runs';
  today: UsagePeriod;
  last7Days: UsagePeriod & { perDay: { day: string; totals: UsageTotals }[] };
  from: IsoDate;
  generatedAt: IsoDate;
}
