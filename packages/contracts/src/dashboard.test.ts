import { describe, expect, it } from 'vitest';
import { waitingByGroup, waitingDecisions, waitingInOrder, type DashboardDecisionKind } from './dashboard.ts';

const of = (...kinds: DashboardDecisionKind[]) => kinds.map((kind) => ({ kind }));

describe('what waits for a person (PLQ-905)', () => {
  it('counts every decision kind, a payer-blocked step too, and no message', () => {
    const waiting = of(
      'workflow_gate',
      'workflow_review',
      'workflow_blocked',
      'deploy_regression',
      'human_task',
      'tool_approval',
      'handoff',
      'instructions_proposal',
      'limit_pause',
      'chain_brake',
      'choice',
      'plan',
      'flow_budget',
    );
    expect(waitingDecisions([...waiting, ...of('mention', 'dm')])).toEqual(waiting);
  });
});

describe('the order of what waits (D190)', () => {
  const item = (key: string, kind: DashboardDecisionKind, minute: number, blocks?: number) => ({
    key,
    kind,
    createdAt: `2026-12-28T10:0${minute}:00Z`,
    ...(blocks === undefined ? {} : { blocks }),
  });

  it('puts what blocks the most work first, then the oldest, in each group', () => {
    const items = [
      item('new', 'workflow_gate', 5, 2),
      item('old', 'tool_approval', 1),
      item('big', 'workflow_gate', 9, 4),
      item('idle', 'instructions_proposal', 0),
      item('older', 'workflow_gate', 2, 2),
    ];
    expect(waitingInOrder(items).map((i) => i.key)).toEqual(['big', 'older', 'new', 'old', 'idle']);
  });

  it('starts with the group of the item that blocks the most, and keeps a fixed order when they are equal', () => {
    const equal = [item('answer', 'choice', 0), item('review', 'workflow_review', 0), item('unblock', 'limit_pause', 0), item('decide', 'handoff', 0)];
    expect(waitingByGroup(equal).map((g) => g.group)).toEqual(['decide', 'unblock', 'review', 'answer']);
    expect(waitingByGroup([...equal, item('stuck', 'workflow_blocked', 9, 3)]).map((g) => g.group)).toEqual(['unblock', 'decide', 'review', 'answer']);
  });

  it('lists exactly the items that are counted', () => {
    const items = [item('m', 'mention', 0), item('g', 'workflow_gate', 0, 3), item('d', 'dm', 0), item('c', 'choice', 0), item('f', 'pr_fix', 0), item('r', 'deploy_regression', 0)];
    expect(new Set(waitingInOrder(items))).toEqual(new Set(waitingDecisions(items)));
  });
});
