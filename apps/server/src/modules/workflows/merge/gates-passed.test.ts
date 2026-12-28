import { describe, expect, it } from 'vitest';
import type { WorkflowGraph } from '@hive/contracts';
import type { StepRow } from '../types.ts';
import { gateInTheWay } from './gates-passed.ts';

const graph = {
  nodes: [
    { id: 'plan', kind: 'approval', label: 'Plan' },
    { id: 'release', kind: 'approval', label: 'Release' },
    { id: 'deploy', kind: 'human_task', label: 'Deploy' },
  ],
  edges: [],
} as unknown as WorkflowGraph;
const step = (nodeId: string, status: StepRow['status'], decision?: string) => ({ id: `s-${nodeId}`, nodeId, status, output: decision ? { decision } : null }) as unknown as StepRow;
const passed = step('plan', 'succeeded', 'approve');
const keyFor = (steps: StepRow[], opened: string[] = []) =>
  gateInTheWay(
    graph,
    steps,
    opened.map((id) => ({ stepId: `s-${id}` })),
  )?.key ?? null;

describe('a merge does not go around a gate', () => {
  it.each([
    ['approved', step('release', 'succeeded', 'approve'), null],
    ['waiting', step('release', 'blocked'), 'mergeGateWaiting'],
    ['not reached', step('release', 'pending'), 'mergeGateAhead'],
    ['rejected with a way back', step('release', 'succeeded', 'reject'), 'mergeGateNotPassed'],
    ['rejected for good', step('release', 'failed', 'reject'), 'mergeGateNotPassed'],
    ['on a branch that was not taken', step('release', 'skipped'), null],
  ])('a gate that is %s', (_name, release, expected) => {
    expect(keyFor([passed, release])).toBe(expected);
  });

  it('a gate that was open when the run ended is not passed, and one without a step is still ahead', () => {
    expect(keyFor([passed, step('release', 'skipped')], ['release'])).toBe('mergeGateNotPassed');
    expect(keyFor([passed])).toBe('mergeGateAhead');
  });

  it('names the waiting gate first', () => {
    expect(keyFor([step('plan', 'pending'), step('release', 'blocked')])).toBe('mergeGateWaiting');
  });
});
