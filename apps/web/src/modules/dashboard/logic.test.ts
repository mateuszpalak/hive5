import { describe, expect, it } from 'vitest';
import type { DashboardActivityItem, DashboardDecision } from '@hive/contracts';
import {
  actionRequest,
  countersHealth,
  DASHBOARD_EVENTS,
  DECIDED_IN_SLOT,
  DECISION_LABEL,
  decisionActions,
  failedRuns,
  gateDecisionLink,
  inlineDecisionLabel,
  moveVisibleWidget,
  moveWidget,
  positionLabel,
  reorderWidget,
  resolveWidgets,
  splitDecisions,
  widgetSpans,
} from './logic';

describe('dashboard widgets', () => {
  it('keeps saved order and visibility, places new widgets after their default predecessor', () => {
    const w = resolveWidgets({
      widgets: [
        { id: 'activity', visible: false },
        { id: 'decisions', visible: true },
        { id: 'nope' as never, visible: true },
      ],
    });
    expect(w.map((x) => x.id)).toEqual(['ask', 'activity', 'reminders', 'usage', 'decisions', 'counters', 'recap', 'agents', 'limits']);
    expect(w.find((x) => x.id === 'activity')!.visible).toBe(false);
    // a layout saved before "Ask an agent" / "Since your last visit": the first goes on top, the second after the counters
    const before = ['decisions', 'counters', 'agents', 'limits', 'activity', 'reminders', 'usage'].map((id) => ({ id: id as never, visible: true }));
    expect(resolveWidgets({ widgets: before }).map((x) => x.id)).toEqual(['ask', 'decisions', 'counters', 'recap', 'agents', 'limits', 'activity', 'reminders', 'usage']);
    expect(resolveWidgets(undefined).map((x) => x.id)).toEqual(['ask', 'decisions', 'counters', 'recap', 'agents', 'limits', 'activity', 'reminders', 'usage']);
    expect(resolveWidgets(undefined).every((x) => x.visible)).toBe(true);
    expect(moveWidget(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveWidget(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });

  it('packs half-width widgets in pairs and stretches a lone one', () => {
    expect(widgetSpans(['decisions', 'counters', 'agents', 'limits', 'activity', 'reminders', 'usage'])).toEqual(['full', 'full', 'half', 'half', 'half', 'half', 'full']);
    expect(widgetSpans(['agents', 'decisions', 'limits', 'activity'])).toEqual(['full', 'full', 'half', 'half']);
    expect(widgetSpans([])).toEqual([]);
  });

  it('reorders by drag and by visible step, skipping hidden widgets', () => {
    const list = [
      { id: 'a', label: 'A', visible: true },
      { id: 'b', label: 'B', visible: false },
      { id: 'c', label: 'C', visible: true },
      { id: 'd', label: 'D', visible: true },
    ];
    expect(reorderWidget(list, 'a', 'd').map((w) => w.id)).toEqual(['b', 'c', 'd', 'a']);
    expect(reorderWidget(list, 'd', 'a').map((w) => w.id)).toEqual(['d', 'a', 'b', 'c']);
    expect(reorderWidget(list, 'a', 'zz')).toBe(list);
    expect(moveVisibleWidget(list, 'a', 1).map((w) => w.id)).toEqual(['b', 'c', 'a', 'd']);
    expect(moveVisibleWidget(list, 'c', -1).map((w) => w.id)).toEqual(['c', 'a', 'b', 'd']);
    expect(moveVisibleWidget(list, 'a', -1)).toBe(list);
    expect(moveVisibleWidget(list, 'd', 1)).toBe(list);
    expect(positionLabel(list, 'c')).toBe('C: pozycja 2 z 3.');
    expect(positionLabel(list, 'b')).toBe('');
  });

  it('maps decisions to actions and requests', () => {
    expect(decisionActions({ kind: 'mention' })).toEqual([]);
    expect(decisionActions({ kind: 'workflow_gate' })).toEqual([]);
    expect(decisionActions({ kind: 'tool_approval' }).map((a) => a.id)).toEqual(['approve', 'reject']);
    expect(gateDecisionLink({ kind: 'workflow_gate', ref: { runId: 'r', nodeId: 'gate 1' } })).toBe('/workflows/runs/r?gate=gate%201');
    expect(gateDecisionLink({ kind: 'tool_approval', ref: { runId: 'r', nodeId: 'n' } })).toBeNull();
    // an agent's proposal to change its instructions is decided on the agent page (diff + edit)
    expect(gateDecisionLink({ kind: 'instructions_proposal', ref: { agentId: 'a', proposalId: 'p' } })).toBe('/agents/a?proposal=p');
    expect(decisionActions({ kind: 'instructions_proposal' })).toEqual([]);
    expect(actionRequest({ kind: 'workflow_gate', ref: { runId: 'r', nodeId: 'gate 1' } }, 'reject')).toEqual({ path: '/api/workflows/runs/r/approvals/gate%201', body: { decision: 'reject' } });
    expect(actionRequest({ kind: 'tool_approval', ref: { approvalId: 'a' } }, 'approve')).toEqual({ path: '/api/agents/approvals/a', body: { decision: 'approve' } });
    expect(actionRequest({ kind: 'handoff', ref: { handoffId: 'h' } }, 'decline')).toEqual({ path: '/api/team/handoffs/h/decide', body: { decision: 'reject' } });
    expect(actionRequest({ kind: 'human_task', ref: { runId: 'r', nodeId: 'n' } }, 'complete')?.path).toBe('/api/workflows/runs/r/steps/n/complete');
    expect(actionRequest({ kind: 'dm', ref: {} }, 'approve')).toBeNull();
  });

  it('decides plans with the plan card itself, unfolded on the Dashboard and in the Inbox (PLQ-438)', () => {
    expect(DECIDED_IN_SLOT.has('plan')).toBe(true);
    expect(decisionActions({ kind: 'plan' })).toEqual([]);
    expect(actionRequest({ kind: 'plan', ref: { planId: 'p' } }, 'approve')).toBeNull();
    expect(inlineDecisionLabel('plan')).toBe('Przejrzyj plan');
    expect(inlineDecisionLabel('choice')).toBe('Odpowiedz');
    expect(inlineDecisionLabel('tool_approval')).toBeNull();
    expect(DECISION_LABEL.plan).toBe('Plan do akceptacji');
    expect(DASHBOARD_EVENTS).toContain('agent.plan.changed');
  });

  it('pluralizes in Polish (1 błąd, 2 błędy, 5 błędów, 12 błędów, 22 błędy)', () => {
    expect([1, 2, 4, 5, 12, 22, 25].map((n) => countersHealth({ errors: { open: n, perDay: [] } }).issues[0]!.label)).toEqual([
      '1 błąd do naprawy',
      '2 błędy do naprawy',
      '4 błędy do naprawy',
      '5 błędów do naprawy',
      '12 błędów do naprawy',
      '22 błędy do naprawy',
      '25 błędów do naprawy',
    ]);
  });

  it('summarizes counter health: calm when nothing needs attention', () => {
    expect(countersHealth({ errors: { open: 0, perDay: [0, 0] }, workflows: { running: 2, blocked: 0, failed: 0 }, automations: { failing: 0, items: [] } })).toEqual({ tone: 'ok', issues: [] });
    const warn = countersHealth({ workflows: { running: 0, blocked: 2, failed: 0 } });
    expect(warn.tone).toBe('warning');
    expect(warn.issues[0]!.label).toBe('2 zablokowane workflow');
    const bad = countersHealth({ errors: { open: 5, perDay: [] }, agents: { working: 0, blocked: 1, items: [] } });
    expect(bad.tone).toBe('danger');
    expect(bad.issues.map((i) => i.label)).toEqual(['5 błędów do naprawy', '1 agent czeka na człowieka']);
  });

  it('drops from the counters what the decision hero already lists', () => {
    const c = { workflows: { running: 0, blocked: 2, failed: 1 } };
    expect(countersHealth(c).issues.map((i) => i.key)).toEqual(['wf-blocked', 'wf-failed']);
    expect(countersHealth(c, { failedRuns: true, workflowDecisions: true })).toEqual({ tone: 'ok', issues: [] });
  });

  it('keeps messages out of the decision hero', () => {
    const d = (kind: DashboardDecision['kind']): DashboardDecision => ({ key: kind, kind, title: kind, link: '/', createdAt: '2026-11-27T10:00:00Z', ref: {} });
    const { decide, read } = splitDecisions([d('mention'), d('workflow_gate'), d('dm'), d('tool_approval'), d('handoff')]);
    expect(decide.map((x) => x.kind)).toEqual(['workflow_gate', 'tool_approval', 'handoff']);
    expect(read.map((x) => x.kind)).toEqual(['mention', 'dm']);
  });

  it('lists workflows whose latest run failed, with the next step', () => {
    const run = (id: string, title: string, at: string, status: DashboardActivityItem['status'], detail?: string): DashboardActivityItem => ({
      key: `workflow_run:${id}`,
      kind: 'workflow_finished',
      title,
      link: `/workflows/runs/${id}`,
      at,
      status,
      ...(detail ? { detail } : {}),
    });
    const list = failedRuns([
      run('a', 'Feature delivery: błąd', '2026-11-27T10:00:00Z', 'failed', 'Osoba uruchamiająca agenta nie ma połączonego konta Claude. Połącz je w Ustawieniach → Konta AI.'),
      run('b', 'Wydanie: błąd', '2026-11-27T09:00:00Z', 'failed', 'Timeout'),
      run('c', 'Wydanie: zakończony', '2026-11-27T11:00:00Z', 'succeeded'),
      run('d', 'Raport: błąd', '2026-11-27T08:00:00Z', 'failed', 'Timeout'),
      { key: 'agent_run:x', kind: 'agent_finished', title: 'Tech Planner: błąd', link: '/', at: '2026-11-27T12:00:00Z', status: 'failed' },
    ]);
    expect(list.map((r) => [r.workflow, r.runId, r.next])).toEqual([
      ['Feature delivery', 'a', 'connect-claude'],
      ['Raport', 'd', 'retry'],
    ]);
  });
});

describe('limit decisions', () => {
  it('offers the limit pause and chain brake decisions in place', () => {
    const p = { kind: 'limit_pause' as const, ref: { pauseId: 'p1', runId: 'r1' } };
    expect(decisionActions(p).map((a) => a.label)).toEqual(['Kontynuuj teraz', 'Wznów po odnowieniu']);
    expect(actionRequest(p, 'after_reset')).toEqual({ path: '/api/agents/limit-pauses/p1/decide', body: { action: 'after_reset' } });
    const b = { kind: 'chain_brake' as const, ref: { brakeId: 'b1', channelId: 'c1', grant: '6' } };
    expect(decisionActions(b).map((a) => a.label)).toEqual(['Kontynuuj (+6)', 'Zatrzymaj łańcuch']);
    expect(actionRequest(b, 'stop')).toEqual({ path: '/api/agents/chain-brakes/b1/decide', body: { action: 'stop' } });
  });

  it('offers "Continue (+N)" and "End" for a flow that reached its budget (PLQ-561 PR 7)', () => {
    const f = { kind: 'flow_budget' as const, ref: { flowId: 'f1', pauseId: 'p1', runId: 'r1', grant: '10', limit: 'decisions' } };
    expect(decisionActions(f).map((a) => a.label)).toEqual(['Kontynuuj (+10)', 'Zakończ flow']);
    expect(decisionActions({ ...f, ref: { ...f.ref, grant: '25', limit: 'window' } }).map((a) => a.label)).toEqual(['Kontynuuj (+25%)', 'Zakończ flow']);
    // at the 7-day maximum only "End" is left
    expect(decisionActions({ ...f, ref: { ...f.ref, grant: '0', limit: 'duration' } }).map((a) => a.id)).toEqual(['end']);
    expect(actionRequest(f, 'continue')).toEqual({ path: '/api/agents/flow-budgets/f1/decide', body: { action: 'continue' } });
    expect(actionRequest(f, 'end')).toEqual({ path: '/api/agents/flow-budgets/f1/decide', body: { action: 'end' } });
  });
});
