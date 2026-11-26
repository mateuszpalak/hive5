import { describe, expect, it } from 'vitest';
import { actionRequest, decisionActions, moveWidget, resolveWidgets } from './logic';

describe('dashboard widgets', () => {
  it('keeps saved order and visibility, appends new widgets', () => {
    const w = resolveWidgets({ widgets: [{ id: 'activity', visible: false }, { id: 'decisions', visible: true }, { id: 'nope' as never, visible: true }] });
    expect(w.map((x) => x.id)).toEqual(['activity', 'decisions', 'counters', 'agents', 'limits', 'reminders', 'usage']);
    expect(w[0]!.visible).toBe(false);
    expect(resolveWidgets(undefined).every((x) => x.visible)).toBe(true);
    expect(moveWidget(['a', 'b', 'c'], 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveWidget(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
  });

  it('maps decisions to actions and requests', () => {
    expect(decisionActions({ kind: 'mention' })).toEqual([]);
    expect(decisionActions({ kind: 'workflow_gate' }).map((a) => a.id)).toEqual(['approve', 'reject']);
    expect(actionRequest({ kind: 'workflow_gate', ref: { runId: 'r', nodeId: 'gate 1' } }, 'reject')).toEqual({ path: '/api/workflows/runs/r/approvals/gate%201', body: { decision: 'reject' } });
    expect(actionRequest({ kind: 'tool_approval', ref: { approvalId: 'a' } }, 'approve')).toEqual({ path: '/api/agents/approvals/a', body: { decision: 'approve' } });
    expect(actionRequest({ kind: 'handoff', ref: { handoffId: 'h' } }, 'decline')).toEqual({ path: '/api/team/handoffs/h/decide', body: { decision: 'reject' } });
    expect(actionRequest({ kind: 'human_task', ref: { runId: 'r', nodeId: 'n' } }, 'complete')?.path).toBe('/api/workflows/runs/r/steps/n/complete');
    expect(actionRequest({ kind: 'dm', ref: {} }, 'approve')).toBeNull();
  });
});
