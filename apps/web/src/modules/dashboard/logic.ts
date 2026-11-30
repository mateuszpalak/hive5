import { DASHBOARD_WIDGETS, type DashboardActivityItem, type DashboardCounters, type DashboardDecision, type DashboardSettings, type DashboardWidgetId } from '@hive/contracts';

/** Widget ids (incl. v3 `reminders` and `usage`, PLAN §15.1 p.2 and p.8). */
export type WidgetId = DashboardWidgetId;
export const WIDGETS: { id: WidgetId; label: string }[] = DASHBOARD_WIDGETS;

/**
 * Widget order + visibility from UserSettings.dashboard. A widget the saved layout doesn't know yet appears
 * (visible) right after the widget that precedes it in the default order, or first when nothing does — so
 * "Ask an agent" lands on top and "Since your last visit" next to the counters, not at the bottom.
 */
export function resolveWidgets(settings: DashboardSettings | undefined): ResolvedWidget[] {
  const saved = (settings?.widgets ?? []) as { id: WidgetId; visible: boolean }[];
  const known = new Map(WIDGETS.map((w) => [w.id, w.label]));
  const out: ResolvedWidget[] = [];
  for (const w of saved) {
    const label = known.get(w.id);
    if (label && !out.some((x) => x.id === w.id)) out.push({ id: w.id, label, visible: w.visible });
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
    out.splice(at, 0, { ...w, visible: true });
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
export type WidgetSpan = 'full' | 'half';

/** Natural width on the two-column (lg) grid: the decision hero and the counters strip need the full row. */
export const WIDGET_SPAN: Record<WidgetId, WidgetSpan> = {
  ask: 'full',
  decisions: 'full',
  recap: 'half',
  counters: 'full',
  agents: 'half',
  limits: 'half',
  activity: 'half',
  reminders: 'half',
  usage: 'half',
};

/**
 * Actual width of each visible widget, in order. Half-width widgets pair up left to right; one left alone in
 * its row (followed by a full-width widget or the end) stretches to the full row instead of leaving a hole.
 * DOM order stays visual order (no `grid-auto-flow: dense`), so dragging and reading order always agree.
 */
export function widgetSpans(ids: readonly WidgetId[]): WidgetSpan[] {
  const out: WidgetSpan[] = [];
  for (let i = 0; i < ids.length; i++) {
    if (WIDGET_SPAN[ids[i]!] === 'full') {
      out.push('full');
      continue;
    }
    const next = ids[i + 1];
    if (next !== undefined && WIDGET_SPAN[next] === 'half') {
      out.push('half', 'half');
      i++;
    } else out.push('full');
  }
  return out;
}

/** Moves `id` one visible slot earlier / later (hidden widgets keep their place in the saved order). */
export function moveVisibleWidget<T extends { id: string; visible: boolean }>(list: T[], id: string, delta: -1 | 1): T[] {
  const from = list.findIndex((w) => w.id === id);
  if (from < 0) return list;
  let to = from + delta;
  while (to >= 0 && to < list.length && !list[to]!.visible) to += delta;
  if (to < 0 || to >= list.length) return list;
  return reorderWidget(list, id, list[to]!.id);
}

/** Drag & drop: puts `activeId` where `overId` is now (the rest shift by one). */
export function reorderWidget<T extends { id: string }>(list: T[], activeId: string, overId: string): T[] {
  const from = list.findIndex((w) => w.id === activeId);
  const to = list.findIndex((w) => w.id === overId);
  if (from < 0 || to < 0 || from === to) return list;
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

/** Screen-reader text after a move: "Agents: position 3 of 5." (counts visible widgets only). */
export function positionLabel(list: { id: string; label: string; visible: boolean }[], id: string): string {
  const visible = list.filter((w) => w.visible);
  const i = visible.findIndex((w) => w.id === id);
  const w = list.find((x) => x.id === id);
  return w && i >= 0 ? `${w.label}: pozycja ${i + 1} z ${visible.length}.` : '';
}

export type DecisionAction = { id: 'approve' | 'reject' | 'accept' | 'decline' | 'complete' | 'continue' | 'after_reset' | 'stop'; label: string; tone: 'primary' | 'ghost' };

/** buttons offered right on the dashboard for a decision (the rest: "Open") */
export function decisionActions(d: Pick<DashboardDecision, 'kind'> & { ref?: DashboardDecision['ref'] }): DecisionAction[] {
  switch (d.kind) {
    // a gate is decided only on its run page, where its rules, checklist and other approvers are visible
    case 'workflow_gate':
      return [];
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
    // F7: a run paused at 95 % of the limit ("Hand off…" and "Cancel" are on its card)
    case 'limit_pause':
      return [
        { id: 'continue', label: 'Kontynuuj teraz', tone: 'primary' },
        { id: 'after_reset', label: 'Wznów po odnowieniu', tone: 'ghost' },
      ];
    // F12: an agent ↔ agent chain waits for the payer
    case 'chain_brake':
      return [
        { id: 'continue', label: d.ref?.['grant'] ? `Kontynuuj (+${d.ref['grant']})` : 'Kontynuuj', tone: 'primary' },
        { id: 'stop', label: 'Zatrzymaj łańcuch', tone: 'ghost' },
      ];
    default:
      return [];
  }
}

/**
 * decisions a module's `dashboard.decision` slot shows and answers in full (PLQ-432 choice cards,
 * PLQ-438 plan cards: approve / revise / reject next to the plan itself)
 */
export const DECIDED_IN_SLOT: ReadonlySet<DashboardDecision['kind']> = new Set(['choice', 'plan']);

/** Dashboard: the button that unfolds such a decision's card right under its row */
export function inlineDecisionLabel(kind: DashboardDecision['kind']): string | null {
  if (!DECIDED_IN_SLOT.has(kind)) return null;
  return kind === 'plan' ? 'Przejrzyj plan' : 'Odpowiedz';
}

/** where a gate is decided: its run page, opened on that gate's decision card */
export function gateDecisionLink(d: Pick<DashboardDecision, 'kind' | 'ref'>): string | null {
  // the diff of proposed agent instructions is read (and edited) on the agent page
  if (d.kind === 'instructions_proposal') {
    const { agentId, proposalId } = d.ref;
    return agentId && proposalId ? `/agents/${encodeURIComponent(agentId)}?proposal=${encodeURIComponent(proposalId)}` : null;
  }
  if (d.kind !== 'workflow_gate') return null;
  const runId = d.ref['runId'];
  const nodeId = d.ref['nodeId'];
  return runId && nodeId ? `/workflows/runs/${encodeURIComponent(runId)}?gate=${encodeURIComponent(nodeId)}` : null;
}

/** REST call behind a dashboard action */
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
  instructions_proposal: 'Zmiana instrukcji agenta',
  limit_pause: 'Wstrzymano przy limicie',
  chain_brake: 'Łańcuch agentów',
  choice: 'Pytanie do Ciebie',
  plan: 'Plan do akceptacji',
};

/** WS events that change what the dashboard shows */
export const DASHBOARD_EVENTS = [
  'agent.approval.requested',
  'agent.approval.decided',
  'agent.proposal.changed',
  'agent.limit_pause.changed',
  'agent.chain_brake.changed',
  'agent.plan.changed',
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
  'chat.decision.changed',
  'knowledge.doc.changed',
  'agent.provider.limits',
  'reminder.changed',
  'reminder.fired',
  'agent.usage.recorded',
] as const;

/** Polish plural of "error": 1 błąd · 2–4 błędy · 5+ (and 12–14) błędów. */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

export type HealthTone = 'ok' | 'warning' | 'danger';
export type HealthIssue = { key: string; label: string; to: string; tone: Exclude<HealthTone, 'ok'> };

/**
 * What in the counters needs attention (errors, blocked / failed workflows, failing automations, agents waiting).
 * `shownElsewhere` drops what the decision hero already lists, so one problem is signalled once.
 */
export function countersHealth(c: Partial<DashboardCounters>, shownElsewhere: { failedRuns?: boolean; workflowDecisions?: boolean } = {}): { tone: HealthTone; issues: HealthIssue[] } {
  const issues: HealthIssue[] = [];
  const n = (v: number, one: string, few: string, many: string) => `${v} ${plural(v, one, few, many)}`;
  if (c.errors?.open) issues.push({ key: 'errors', label: n(c.errors.open, 'błąd do naprawy', 'błędy do naprawy', 'błędów do naprawy'), to: '/tasks', tone: 'danger' });
  if (c.automations?.failing)
    issues.push({ key: 'automations', label: n(c.automations.failing, 'automatyzacja z błędem', 'automatyzacje z błędami', 'automatyzacji z błędami'), to: '/automations', tone: 'danger' });
  if (c.workflows?.blocked && !shownElsewhere.workflowDecisions)
    issues.push({ key: 'wf-blocked', label: n(c.workflows.blocked, 'zablokowany workflow', 'zablokowane workflow', 'zablokowanych workflow'), to: '/workflows', tone: 'warning' });
  if (c.workflows?.failed && !shownElsewhere.failedRuns)
    issues.push({ key: 'wf-failed', label: n(c.workflows.failed, 'nieudany workflow (7 dni)', 'nieudane workflow (7 dni)', 'nieudanych workflow (7 dni)'), to: '/workflows', tone: 'warning' });
  if (c.agents?.blocked)
    issues.push({ key: 'agents', label: n(c.agents.blocked, 'agent czeka na człowieka', 'agenci czekają na człowieka', 'agentów czeka na człowieka'), to: '/agents', tone: 'warning' });
  const tone: HealthTone = issues.some((i) => i.tone === 'danger') ? 'danger' : issues.length ? 'warning' : 'ok';
  return { tone, issues };
}

// ---- the decision hero ----------------------------------------------------------------------------

/** Messages are worth reading, not deciding: they go to "To read", never to the hero. */
export const MESSAGE_KINDS: readonly DashboardDecision['kind'][] = ['mention', 'dm'];
export const WORKFLOW_DECISION_KINDS: readonly DashboardDecision['kind'][] = ['workflow_gate', 'workflow_review', 'human_task'];

/** Real decisions (gates, reviews, workflow tasks, tool approvals, handoffs) vs. things to read (mentions, DMs). */
export function splitDecisions(decisions: DashboardDecision[]): { decide: DashboardDecision[]; read: DashboardDecision[] } {
  const decide: DashboardDecision[] = [];
  const read: DashboardDecision[] = [];
  for (const d of decisions) (MESSAGE_KINDS.includes(d.kind) ? read : decide).push(d);
  return { decide, read };
}

export type FailedRun = { key: string; runId: string; workflow: string; error: string | null; link: string; at: string; next: 'connect-claude' | 'retry' };

const runName = (a: DashboardActivityItem) => a.title.replace(/:\s*[^:]*$/, '').trim() || a.title;

/**
 * Workflow runs whose LATEST run failed (a later success of the same workflow clears it), newest first.
 * The next action follows the error: a missing Claude account → connect it, otherwise → run again.
 */
export function failedRuns(activity: DashboardActivityItem[], limit = 3): FailedRun[] {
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
      next: a.detail && /konta? claude|konta ai/i.test(a.detail) ? 'connect-claude' : 'retry',
    }));
}
