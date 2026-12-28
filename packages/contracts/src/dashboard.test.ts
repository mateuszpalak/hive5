import { describe, expect, it } from 'vitest';
import { waitingDecisions, type DashboardDecisionKind } from './dashboard.ts';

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
