import { describe, expect, it } from 'vitest';
import { findAgentRun, storedAgentRuns, storedLinearContext, storedLinearObject } from './stored-json.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

const run = { runId: 'r1', agentId: 'a1', agentName: 'Coder', status: 'running', startedAt: '2026-12-01T00:00:00.000Z', finishedAt: null, startedBy: { kind: 'user', id: 'u1' } };

describe('task agent runs', () => {
  it('keeps every stored entry, malformed ones too, so a write does not lose them', () => {
    const { calls, log } = capture();
    const runs = storedAgentRuns({ agentRuns: [run, { note: 'odd' }] }, log, 't1');
    expect(runs).toEqual([run, { note: 'odd' }]);
    expect(storedAgentRuns({}, log, 't1')).toEqual([]);
    expect(calls).toEqual([]);
    expect(storedAgentRuns({ agentRuns: 'the secret' }, log, 't1')).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('finds a run by id and refuses a malformed match', () => {
    const { calls, log } = capture();
    expect(findAgentRun([{ note: 'odd' }, run], 'r1', log, 't1')).toEqual({ index: 1, run });
    expect(findAgentRun([run], 'r2', log, 't1')).toBeNull();
    expect(findAgentRun([{ runId: 'r1', agentName: 'the secret' }], 'r1', log, 't1')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('linear task context', () => {
  it('reads the stored context', () => {
    const { calls, log } = capture();
    const linear = { identifier: 'ENG-1', url: 'u', stateId: 's', stateName: 'Todo', teamId: null, teamKey: null, assigneeEmail: null, updatedAt: null };
    expect(storedLinearContext({ linear }, log, 't1')).toEqual(linear);
    expect(storedLinearContext({}, log, 't1')).toBeNull();
    expect(storedLinearObject({ linear }, log, 't1')).toEqual(linear);
    expect(storedLinearObject({}, log, 't1')).toEqual({});
    expect(calls).toEqual([]);
  });

  it('falls back for a malformed context', () => {
    const { calls, log } = capture();
    expect(storedLinearContext({ linear: { stateId: 5, identifier: 'the secret' } }, log, 't1')).toBeNull();
    expect(storedLinearObject({ linear: ['the secret'] }, log, 't1')).toEqual({});
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});
