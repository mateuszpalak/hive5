import { DASHBOARD_WIDGETS, type DashboardDecision, type DashboardSettings, type DashboardWidgetId } from '@hive/contracts';

/** Widget ids (incl. v3 `reminders` and `usage`, PLAN §15.1 p.2 and p.8). */
export type WidgetId = DashboardWidgetId;
export const WIDGETS: { id: WidgetId; label: string }[] = DASHBOARD_WIDGETS;

/** Widget order + visibility from UserSettings.dashboard (new widgets appear at the end, visible). */
export function resolveWidgets(settings: DashboardSettings | undefined): { id: WidgetId; label: string; visible: boolean }[] {
  const saved = (settings?.widgets ?? []) as { id: WidgetId; visible: boolean }[];
  const known = new Map(WIDGETS.map((w) => [w.id, w.label]));
  const out: { id: WidgetId; label: string; visible: boolean }[] = [];
  for (const w of saved) {
    const label = known.get(w.id);
    if (label && !out.some((x) => x.id === w.id)) out.push({ id: w.id, label, visible: w.visible });
  }
  for (const w of WIDGETS) if (!out.some((x) => x.id === w.id)) out.push({ ...w, visible: true });
  return out;
}

export function moveWidget<T>(list: T[], index: number, delta: -1 | 1): T[] {
  const j = index + delta;
  if (j < 0 || j >= list.length) return list;
  const copy = [...list];
  [copy[index], copy[j]] = [copy[j]!, copy[index]!];
  return copy;
}

export type DecisionAction = { id: 'approve' | 'reject' | 'accept' | 'decline' | 'complete'; label: string; tone: 'primary' | 'ghost' };

/** buttons offered right on the dashboard for a decision (the rest: „Otwórz”) */
export function decisionActions(d: Pick<DashboardDecision, 'kind'>): DecisionAction[] {
  switch (d.kind) {
    case 'workflow_gate':
    case 'tool_approval':
      return [
        { id: 'approve', label: 'Zatwierdź', tone: 'primary' },
        { id: 'reject', label: 'Odrzuć', tone: 'ghost' },
      ];
    case 'handoff':
      return [
        { id: 'accept', label: 'Przyjmij', tone: 'primary' },
        { id: 'decline', label: 'Odrzuć', tone: 'ghost' },
      ];
    case 'human_task':
      return [{ id: 'complete', label: 'Oznacz jako wykonane', tone: 'primary' }];
    default:
      return [];
  }
}

/** REST call behind a dashboard action */
export function actionRequest(d: Pick<DashboardDecision, 'kind' | 'ref'>, action: DecisionAction['id']): { path: string; body: Record<string, unknown> } | null {
  const r = d.ref;
  switch (d.kind) {
    case 'workflow_gate':
      return r['runId'] && r['nodeId'] ? { path: `/api/workflows/runs/${r['runId']}/approvals/${encodeURIComponent(r['nodeId'])}`, body: { decision: action === 'approve' ? 'approve' : 'reject' } } : null;
    case 'tool_approval':
      return r['approvalId'] ? { path: `/api/agents/approvals/${r['approvalId']}`, body: { decision: action === 'approve' ? 'approve' : 'reject' } } : null;
    case 'handoff':
      return r['handoffId'] ? { path: `/api/team/handoffs/${r['handoffId']}/decide`, body: { decision: action === 'accept' ? 'accept' : 'reject' } } : null;
    case 'human_task':
      return r['runId'] && r['nodeId'] ? { path: `/api/workflows/runs/${r['runId']}/steps/${encodeURIComponent(r['nodeId'])}/complete`, body: {} } : null;
    default:
      return null;
  }
}

export const DECISION_LABEL: Record<DashboardDecision['kind'], string> = {
  workflow_gate: 'Bramka akceptacji',
  workflow_review: 'Sprawdź ręcznie',
  human_task: 'Zadanie w workflow',
  tool_approval: 'Zgoda dla agenta',
  handoff: 'Prośba o wykonanie',
  mention: 'Wzmianka',
  dm: 'Wiadomość',
};

/** WS events that change what the dashboard shows */
export const DASHBOARD_EVENTS = [
  'agent.approval.requested',
  'agent.approval.decided',
  'agent.status.changed',
  'agent.run.finished',
  'workflow.run.updated',
  'workflow.approval.requested',
  'workflow.approval.decided',
  'workflow.review.requested',
  'workflow.review.decided',
  'task.created',
  'task.updated',
  'task.deleted',
  'team.handoff.changed',
  'automation.run.finished',
  'runner.device.changed',
  'chat.message.created',
  'knowledge.doc.changed',
  'agent.provider.limits',
  'reminder.changed',
  'reminder.fired',
  'agent.usage.recorded',
] as const;
