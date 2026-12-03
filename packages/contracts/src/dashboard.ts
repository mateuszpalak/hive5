import type { Id, IsoDate, OrgRole, ProviderLimits } from './domain.ts';
import type { UsageTotals } from './agents-v3.ts';
import type { ServerLocale } from './server-messages.ts';

/**
 * PLAN §14: the dashboard ("what matters now"). Every module contributes what it knows (pending
 * decisions, counters, activity) through the `dashboard` service; the dashboard module merges the
 * contributions for the signed-in person (optionally filtered to one project).
 */

export type DashboardDecisionKind =
  'workflow_gate' | 'workflow_review' | 'human_task' | 'tool_approval' | 'handoff' | 'mention' | 'dm' | 'instructions_proposal' | 'limit_pause' | 'chain_brake' | 'choice' | 'plan' | 'flow_budget';

/** Something waiting for the viewer, with actions available right on the dashboard. */
export interface DashboardDecision {
  /** stable key (kind + id) */
  key: string;
  kind: DashboardDecisionKind;
  title: string;
  detail?: string;
  /** in-app link to the details */
  link: string;
  createdAt: IsoDate;
  projectId?: Id | null;
  /**
   * identifiers the web uses to act (approve / reject / accept …):
   *  workflow_gate: runId, nodeId · workflow_review: runId, nodeId · tool_approval: approvalId ·
   *  handoff: handoffId · human_task: runId, nodeId, taskId · mention / dm: channelId, messageId ·
   *  instructions_proposal: proposalId, agentId · limit_pause: pauseId, runId · chain_brake: brakeId, channelId ·
   *  choice: channelId, messageId (+ decisionId for a decision request) ·
   *  plan: planId, runId, agentId, version (PLQ-438, "Plan first") ·
   *  flow_budget: flowId, grant (+ pauseId, runId for a chat / task run; workflowRunId for a workflow) (PLQ-561 PR 7)
   */
  ref: Record<string, string>;
  /** who asks (agent / person name) */
  from?: string;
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
  /** open errors to fix (Sentry tasks) + new ones per day, oldest first (7 days) */
  errors: { open: number; perDay: number[] } | null;
  /** tasks per status/column: the viewer's and the team's */
  tasks: { columns: { key: string; label: string }[]; mine: Record<string, number>; team: Record<string, number> } | null;
  /** pull requests awaiting review (GitHub events) and tasks in review */
  reviews: { pullRequests: number; tasksInReview: number } | null;
  workflows: { running: number; blocked: number; failed: number } | null;
  agents: { working: number; blocked: number; items: DashboardAgentItem[] } | null;
  automations: { failing: number; items: DashboardAutomationItem[] } | null;
  devices: { online: number; total: number } | null;
  /** v3 (PLAN §15.1 p.8): agent token use and cost: the viewer's runs (admins: the org) */
  usage?: { today: UsageTotals; last7Days: UsageTotals; scope: 'mine' | 'org' } | null;
  /** v3 (PLAN §15.1 p.2): the viewer's reminders that fired and are not done */
  reminders?: { due: number; next: IsoDate | null } | null;
  /** PLQ-430: tool calls Hive5 allowed without asking the viewer today (their time zone): rules and autonomy levels */
  autoDecided?: { today: number; since: IsoDate } | null;
  /**
   * PLQ-561 (D57): agent decisions of decide-and-report runs reported to the viewer: `unreviewed`
   * nobody kept or changed yet (status `decided`), `today` made today (server day), `latestRunId`
   * the run of the newest unreviewed one (where to look when Inbox is off)
   */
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
  /** "Mark as seen" of "Since your last visit", per org (server time of the dashboard data) */
  recapSeenAt?: Record<Id, IsoDate>;
  /** the agent last asked from "Ask an agent", per org (the picker's default) */
  askAgentId?: Record<Id, Id>;
  /** "Stay on the Dashboard" after sending from "Ask an agent" */
  askStay?: boolean;
}

export interface DashboardQuery {
  orgId: Id;
  userId: Id;
  role: OrgRole;
  /** filter to one project (null = everything) */
  projectId: Id | null;
  /**
   * PLQ-490 (D42): the viewer's language. Card titles and details the server writes are rendered
   * in it (absent = English).
   */
  locale?: ServerLocale;
}

export interface DashboardContribution {
  decisions?: DashboardDecision[];
  counters?: Partial<DashboardCounters>;
  activity?: DashboardActivityItem[];
}

export interface DashboardContributor {
  /** module id (errors of one contributor never break the dashboard) */
  id: string;
  collect(query: DashboardQuery): Promise<DashboardContribution>;
}

export interface DashboardService {
  register(contributor: DashboardContributor): void;
}

export interface DashboardData {
  decisions: DashboardDecision[];
  counters: DashboardCounters;
  activity: DashboardActivityItem[];
  /** the viewer's Claude limits (null = not connected / unavailable) */
  limits: ProviderLimits | null;
  /** does the viewer see anyone else's limits (shortcut to "Team limits") */
  teamLimits: { visible: number; available: number | null } | null;
  /** contributors that failed (shown as a hint, the rest still renders) */
  unavailable: string[];
  generatedAt: IsoDate;
}

export type DashboardWidgetId = 'ask' | 'decisions' | 'counters' | 'recap' | 'limits' | 'activity' | 'agents' | 'reminders' | 'usage';

/** Default order. A widget missing from a saved layout is placed after its predecessor here (first when none). */
export const DASHBOARD_WIDGETS: { id: DashboardWidgetId; label: string }[] = [
  /** "Ask an agent": start a request in the agent's DM, in a new conversation tab */
  { id: 'ask', label: 'Ask an agent' },
  { id: 'decisions', label: 'Needs your decision' },
  { id: 'counters', label: 'Counters and status' },
  /** "Since your last visit": what changed since the person last marked the recap as seen */
  { id: 'recap', label: 'Since your last visit' },
  { id: 'agents', label: 'Agents working now' },
  { id: 'limits', label: 'My Claude limits' },
  { id: 'activity', label: 'Recent activity' },
  /** v3 (PLAN §15.1 p.2) */
  { id: 'reminders', label: 'Reminders' },
  /** v3 (PLAN §15.1 p.8) */
  { id: 'usage', label: 'Agent cost' },
];

/**
 * `UserSettings.dashboard` (stored with PATCH /api/me/settings). The dashboard follows the app's
 * project context (`currentProjectId`, D36); the old `dashboard.projectId` filter is gone and the
 * server drops it from stored settings (PLQ-460).
 */
export interface DashboardSettings {
  widgets?: { id: DashboardWidgetId; visible: boolean }[];
  /** "Mark as seen" of "Since your last visit", per org (server time of the dashboard data) */
  recapSeenAt?: Record<Id, IsoDate>;
  /** the agent last asked from "Ask an agent", per org (the picker's default) */
  askAgentId?: Record<Id, Id>;
  /** "Stay on the Dashboard" after sending from "Ask an agent" */
  askStay?: boolean;
}
