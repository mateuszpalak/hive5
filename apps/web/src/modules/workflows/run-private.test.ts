import { describe, expect, it } from 'vitest';
import { mergeRunUpdate } from './api';
import type { RunDetail, RunView } from './types';

const run = (over: Partial<RunView> = {}): RunView =>
  ({
    id: 'r1',
    workflowId: 'w1',
    workflowVersion: 1,
    orgId: 'o1',
    projectId: null,
    taskId: null,
    status: 'running',
    context: { note: 'secret plan' },
    startedBy: { kind: 'user', id: 'u1' },
    startedAt: '2026-12-04T10:00:00.000Z',
    finishedAt: null,
    steps: [{ id: 's1', runId: 'r1', nodeId: 'work', status: 'running', attempt: 1, input: {}, output: { result: 'draft' }, log: 'working', error: null, startedAt: null, finishedAt: null }],
    error: null,
    workflowName: 'Flow',
    edgeStates: {},
    updatedAt: '2026-12-04T10:00:00.000Z',
    ...over,
  }) as RunView;

const detail = (r: RunView, restricted?: boolean): RunDetail => ({ run: r, graph: { nodes: [], edges: [] }, approvals: [], artifacts: [], workflow: null, ...(restricted ? { restricted } : {}) });

/** PLQ-608 (D66): the org hears a status-only copy of `workflow.run.updated`; participants also the full one. */
describe('mergeRunUpdate', () => {
  it('a status-only copy updates the status of a participant page but keeps its content', () => {
    const next = mergeRunUpdate(detail(run()), run({ status: 'succeeded', finishedAt: '2026-12-04T10:05:00.000Z', context: {}, steps: [], restricted: true }));
    expect(next.run.status).toBe('succeeded');
    expect(next.run.finishedAt).toBe('2026-12-04T10:05:00.000Z');
    expect(next.run.context).toEqual({ note: 'secret plan' });
    expect(next.run.steps[0]!.output).toEqual({ result: 'draft' });
    expect(next.run.restricted).toBeUndefined();
  });

  it('a restricted page takes the status-only copy as it is', () => {
    const next = mergeRunUpdate(detail(run({ context: {}, restricted: true }), true), run({ status: 'failed', context: {}, restricted: true }));
    expect(next.run.status).toBe('failed');
    expect(next.run.context).toEqual({});
  });

  it('a full view replaces the run of a participant page', () => {
    const next = mergeRunUpdate(detail(run()), run({ status: 'blocked', context: { note: 'changed' } }));
    expect(next.run.status).toBe('blocked');
    expect(next.run.context).toEqual({ note: 'changed' });
  });
});
