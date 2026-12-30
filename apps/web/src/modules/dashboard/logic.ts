import {
  DASHBOARD_WIDGETS,
  dashboardSettingsSchema,
  isWaitingDecision,
  waitingInOrder,
  type DashboardActivityItem,
  type DashboardCounters,
  type DashboardData,
  type DashboardDecision,
  type DashboardSettings,
  type DashboardWidgetId,
} from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { decisionKindMessages } from './decision-kinds.messages';
import { homeMessages } from './home.messages';
import { dashboardMessages } from './messages';

const { t } = dashboardMessages;

export type WidgetId = DashboardWidgetId;
export const WIDGETS: { id: WidgetId; readonly label: string }[] = DASHBOARD_WIDGETS.map(({ id }) => ({
  id,
  get label() {
    return t(`widget.${id}`);
  },
}));

export function dashboardSettingsOf(settings: Readonly<Record<string, unknown>>): DashboardSettings {
  const parsed = dashboardSettingsSchema.safeParse(rawDashboardOf(settings));
  return parsed.success ? parsed.data : {};
}

export function rawDashboardOf(settings: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const raw = settings['dashboard'];
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

export function dashboardWrite(settings: Readonly<Record<string, unknown>>, patch: Partial<DashboardSettings>): Record<string, unknown> {
  return { ...rawDashboardOf(settings), ...dashboardSettingsOf(settings), ...patch };
}

export function unknownWidgets(settings: DashboardSettings): { id: string; visible: boolean }[] {
  return (settings.widgets ?? []).filter((w) => !WIDGETS.some((known) => known.id === w.id));
}

export function resolveWidgets(settings: DashboardSettings | undefined): ResolvedWidget[] {
  const saved = settings?.widgets ?? [];
  const out: ResolvedWidget[] = [];
  for (const w of saved) {
    const known = WIDGETS.find((k) => k.id === w.id);
    if (known && !out.some((x) => x.id === known.id)) out.push({ id: known.id, label: known.label, visible: w.visible });
  }
  WIDGETS.forEach((w, i) => {
    if (out.some((x) => x.id === w.id)) return;
    let at = 0;
    for (let j = i - 1; j >= 0; j--) {
      const k = out.findIndex((x) => x.id === WIDGETS[j]!.id);
      if (k >= 0) {
        at = k + 1;
        break;
      }
    }
    out.splice(at, 0, { id: w.id, label: w.label, visible: true });
  });
  return out;
}

export function moveWidget<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const j = index + delta;
  if (j < 0 || j >= list.length) return list;
  const copy = [...list];
  [copy[index], copy[j]] = [copy[j]!, copy[index]!];
  return copy;
}

export type ResolvedWidget = { id: WidgetId; label: string; visible: boolean };

export function reorderWidget<T extends { id: string }>(list: T[], activeId: string, overId: string): T[] {
  const from = list.findIndex((w) => w.id === activeId);
  const to = list.findIndex((w) => w.id === overId);
  if (from < 0 || to < 0 || from === to) return list;
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

export type DecisionAction = { id: 'approve' | 'reject' | 'accept' | 'decline' | 'complete' | 'continue' | 'after_reset' | 'stop' | 'end'; label: string; tone: 'primary' | 'ghost' };

export function decisionActions(d: Pick<DashboardDecision, 'kind'> & { ref?: DashboardDecision['ref'] }): DecisionAction[] {
  switch (d.kind) {
    case 'workflow_gate':
      return [];
    case 'tool_approval':
      return [
        { id: 'approve', label: t('action.approve'), tone: 'primary' },
        { id: 'reject', label: t('action.reject'), tone: 'ghost' },
      ];
    case 'handoff':
      return [
        { id: 'accept', label: t('action.accept'), tone: 'primary' },
        { id: 'decline', label: t('action.reject'), tone: 'ghost' },
      ];
    case 'human_task':
      return [{ id: 'complete', label: t('action.complete'), tone: 'primary' }];
    case 'limit_pause':
      if (d.ref?.['resumedBy'] === 'payer') return [];
      return [
        { id: 'continue', label: t('action.continue'), tone: 'primary' },
        { id: 'after_reset', label: t('action.afterReset'), tone: 'ghost' },
      ];
    case 'chain_brake':
      return [
        { id: 'continue', label: d.ref?.['grant'] ? t('action.continueGrant', { grant: d.ref['grant'] }) : t('action.continueChain'), tone: 'primary' },
        { id: 'stop', label: t('action.stopChain'), tone: 'ghost' },
      ];
    case 'flow_budget': {
      const grant = Number(d.ref?.['grant'] ?? 0);
      const unit = d.ref?.['limit'] === 'window' ? 'action.continueFlowPercent' : d.ref?.['limit'] === 'duration' ? 'action.continueFlowHours' : 'action.continueGrant';
      const end: DecisionAction = { id: 'end', label: t('action.endFlow'), tone: 'ghost' };
      return grant > 0 ? [{ id: 'continue', label: t(unit, { grant }), tone: 'primary' }, end] : [end];
    }
    default:
      return [];
  }
}

export const DECIDED_IN_SLOT: ReadonlySet<DashboardDecision['kind']> = new Set(['choice', 'plan']);

export const hasActionsInSlot = (d: Pick<DashboardDecision, 'kind' | 'ref'>): boolean => d.kind === 'workflow_blocked' && Boolean(d.ref['fix']);

export const decidedAtSource = (d: Pick<DashboardDecision, 'kind' | 'ref'>): boolean => decisionActions(d).length === 0 && !DECIDED_IN_SLOT.has(d.kind) && !hasActionsInSlot(d);

export function inlineDecisionLabel(kind: DashboardDecision['kind']): string | null {
  if (!DECIDED_IN_SLOT.has(kind)) return null;
  return kind === 'plan' ? t('decision.reviewPlan') : t('decision.answer');
}

export function gateDecisionLink(d: Pick<DashboardDecision, 'kind' | 'ref'>): string | null {
  if (d.kind === 'instructions_proposal') {
    const { agentId, proposalId } = d.ref;
    return agentId && proposalId ? `/agents/${encodeURIComponent(agentId)}?proposal=${encodeURIComponent(proposalId)}` : null;
  }
  if (d.kind !== 'workflow_gate') return null;
  const runId = d.ref['runId'];
  const nodeId = d.ref['nodeId'];
  return runId && nodeId ? `/workflows/runs/${encodeURIComponent(runId)}?gate=${encodeURIComponent(nodeId)}` : null;
}

export function actionRequest(d: Pick<DashboardDecision, 'kind' | 'ref'>, action: DecisionAction['id']): { path: string; body: Record<string, unknown> } | null {
  const r = d.ref;
  switch (d.kind) {
    case 'workflow_gate':
      return r['runId'] && r['nodeId']
        ? { path: `/api/workflows/runs/${r['runId']}/approvals/${encodeURIComponent(r['nodeId'])}`, body: { decision: action === 'approve' ? 'approve' : 'reject' } }
        : null;
    case 'tool_approval':
      return r['approvalId'] ? { path: `/api/agents/approvals/${r['approvalId']}`, body: { decision: action === 'approve' ? 'approve' : 'reject' } } : null;
    case 'handoff':
      return r['handoffId'] ? { path: `/api/team/handoffs/${r['handoffId']}/decide`, body: { decision: action === 'accept' ? 'accept' : 'reject' } } : null;
    case 'human_task':
      return r['runId'] && r['nodeId'] ? { path: `/api/workflows/runs/${r['runId']}/steps/${encodeURIComponent(r['nodeId'])}/complete`, body: {} } : null;
    case 'limit_pause':
      return r['pauseId'] ? { path: `/api/agents/limit-pauses/${r['pauseId']}/decide`, body: { action: action === 'after_reset' ? 'after_reset' : 'continue' } } : null;
    case 'chain_brake':
      return r['brakeId'] ? { path: `/api/agents/chain-brakes/${r['brakeId']}/decide`, body: { action: action === 'stop' ? 'stop' : 'continue' } } : null;
    case 'flow_budget':
      return r['flowId'] ? { path: `/api/agents/flow-budgets/${r['flowId']}/decide`, body: { action: action === 'end' ? 'end' : 'continue' } } : null;
    default:
      return null;
  }
}

const DECISION_KINDS = [
  'workflow_gate',
  'workflow_review',
  'workflow_blocked',
  'deploy_regression',
  'human_task',
  'tool_approval',
  'handoff',
  'mention',
  'dm',
  'instructions_proposal',
  'limit_pause',
  'chain_brake',
  'flow_budget',
  'choice',
  'plan',
  'pr_fix',
  'work_stream',
  'result_review',
] as const satisfies readonly DashboardDecision['kind'][];

export const DECISION_LABEL: Readonly<Record<DashboardDecision['kind'], string>> = lazyRecord(DECISION_KINDS, (k) => decisionKindMessages.t(k));

export const DASHBOARD_EVENTS = [
  'agent.approval.requested',
  'agent.approval.decided',
  'agent.proposal.changed',
  'agent.limit_pause.changed',
  'agent.chain_brake.changed',
  'agent.flow_budget.changed',
  'agent.plan.changed',
  'agent.review.changed',
  'agent.status.changed',
  'agent.run.finished',
  'workflow.run.updated',
  'workflow.stream.changed',
  'workflow.approval.requested',
  'workflow.approval.decided',
  'workflow.review.requested',
  'workflow.review.decided',
  'workflow.deploy_check.changed',
  'task.created',
  'task.updated',
  'task.deleted',
  'team.handoff.changed',
  'automation.run.finished',
  'automation.pr_fix.changed',
  'runner.device.changed',
  'chat.message.created',
  'chat.decision.changed',
  'knowledge.doc.changed',
  'agent.provider.limits',
  'reminder.changed',
  'reminder.fired',
  'agent.usage.recorded',
] as const;

export type HealthTone = 'ok' | 'warning' | 'danger';
export type HealthIssue = { key: string; label: string; to: string; tone: Exclude<HealthTone, 'ok'> };

export interface ShownElsewhere {
  failedRuns?: boolean;
  workflowRuns?: number;
  waiting?: boolean;
}

export function listedInNeedsYou(data: Pick<DashboardData, 'decisions' | 'activity'>): ShownElsewhere {
  const waiting = data.decisions.filter(isWaitingDecision);
  const failed = failedRuns(data.activity, Number.POSITIVE_INFINITY).length;
  return {
    failedRuns: failed > 0 && failed <= FAILED_RUNS_LISTED,
    workflowRuns: new Set(waiting.filter((d) => WORKFLOW_DECISION_KINDS.includes(d.kind)).map((d) => d.ref['runId'])).size,
    waiting: waiting.length > 0,
  };
}

export function blockedElsewhere(c: Partial<DashboardCounters>, shownElsewhere: ShownElsewhere): number {
  const blocked = c.workflows?.blocked ?? 0;
  return blocked > (shownElsewhere.workflowRuns ?? 0) ? blocked : 0;
}

export function countersHealth(c: Partial<DashboardCounters>, shownElsewhere: ShownElsewhere = {}, waitingUnlisted = 0): { tone: HealthTone; issues: HealthIssue[] } {
  const issues: HealthIssue[] = [];
  const blocked = blockedElsewhere(c, shownElsewhere);
  if (waitingUnlisted) issues.push({ key: 'waiting', label: homeMessages.t('needs.count', { count: waitingUnlisted }), to: '/dashboard?tab=needs', tone: 'warning' });
  if (c.errors?.open) issues.push({ key: 'errors', label: t('health.errors', { count: c.errors.open }), to: '/tasks', tone: 'danger' });
  if (c.automations?.failing) issues.push({ key: 'automations', label: t('health.automations', { count: c.automations.failing }), to: '/automations', tone: 'danger' });
  if (blocked) issues.push({ key: 'wf-blocked', label: t('health.wfBlocked', { count: blocked }), to: '/workflows', tone: 'warning' });
  if (c.workflows?.failed && !shownElsewhere.failedRuns) issues.push({ key: 'wf-failed', label: t('health.wfFailed', { count: c.workflows.failed }), to: '/workflows', tone: 'warning' });
  if (c.agents?.blocked) issues.push({ key: 'agents', label: t('health.agents', { count: c.agents.blocked }), to: '/agents', tone: 'warning' });
  const tone: HealthTone = issues.some((i) => i.tone === 'danger') ? 'danger' : issues.length ? 'warning' : 'ok';
  return { tone, issues };
}

export const WORKFLOW_DECISION_KINDS: readonly DashboardDecision['kind'][] = ['workflow_gate', 'workflow_review', 'workflow_blocked', 'human_task'];

export function splitDecisions(decisions: DashboardDecision[]): { decide: DashboardDecision[]; read: DashboardDecision[] } {
  return { decide: waitingInOrder(decisions), read: decisions.filter((d) => !isWaitingDecision(d)) };
}

export const FAILED_RUNS_LISTED = 3;

export type FailedRun = { key: string; runId: string; workflow: string; error: string | null; link: string; at: string; next: 'connect-claude' | 'retry' };

const runName = (a: DashboardActivityItem) => a.title.replace(/:\s*[^:]*$/, '').trim() || a.title;

export function failedRuns(activity: DashboardActivityItem[], limit = FAILED_RUNS_LISTED): FailedRun[] {
  const latest = new Map<string, DashboardActivityItem>();
  for (const a of activity) {
    if (a.kind !== 'workflow_finished' && a.kind !== 'deploy') continue;
    if (!a.key.startsWith('workflow_run:')) continue;
    const name = runName(a);
    const prev = latest.get(name);
    if (!prev || prev.at < a.at) latest.set(name, a);
  }
  return [...latest.values()]
    .filter((a) => a.status === 'failed')
    .sort((a, b) => (a.at < b.at ? 1 : -1))
    .slice(0, limit)
    .map((a) => ({
      key: a.key,
      runId: a.key.slice('workflow_run:'.length),
      workflow: runName(a),
      error: a.detail ?? null,
      link: a.link,
      at: a.at,
      next: a.detail && /konta? claude|konta ai|claude account|ai account/i.test(a.detail) ? 'connect-claude' : 'retry',
    }));
}
