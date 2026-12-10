import { describe, expect, it } from 'vitest';
import { contextAssignee, readCarry, revisionOfRow, storedJsonObject } from './stored-json.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

describe('revisionOfRow', () => {
  const base = { id: 'run-2', revisionOf: 'run-1', fromNode: 'n1' };

  it('reads the stored revision info', () => {
    const { calls, log } = capture();
    const revision = { runId: 'run-1', nodeId: 'n1', key: 'k2', previousKey: 'k1', decisionId: null, requestedBy: 'u1', comment: 'why' };
    expect(revisionOfRow({ ...base, revision }, log)).toEqual(revision);
    expect(revisionOfRow({ ...base, revision: {} }, log)).toEqual({ runId: 'run-1', nodeId: 'n1', key: '', previousKey: null, decisionId: null, requestedBy: '', comment: null });
    expect(revisionOfRow({ ...base, revisionOf: null, revision }, log)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('falls back to empty fields for a malformed row', () => {
    const { calls, log } = capture();
    expect(revisionOfRow({ ...base, revision: { key: 7, comment: 'the secret' } }, log)).toEqual({
      runId: 'run-1',
      nodeId: 'n1',
      key: '',
      previousKey: null,
      decisionId: null,
      requestedBy: '',
      comment: null,
    });
    expect(revisionOfRow({ ...base, revision: 'the secret' }, log)?.key).toBe('');
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('readCarry', () => {
  const result = {
    index: 0,
    provider: 'claude',
    model: null,
    status: 'succeeded',
    verdict: 'approve',
    findings: [{ severity: 'minor', file: null, lineStart: null, lineEnd: null, title: 'T', body: 'B', suggestion: null }],
  };

  it('reads the carried results and skips', () => {
    const { calls, log } = capture();
    const carry = readCarry({ reviewCarry: { results: [result, { ...result, index: 1, status: 'failed' }], skipped: [{ index: 2, provider: 'codex', model: 'm' }] } }, log, 's1');
    expect(carry).toEqual({ results: [result], skipped: [{ index: 2, provider: 'codex', model: 'm' }] });
    expect(readCarry({}, log)).toEqual({ results: [], skipped: [] });
    expect(calls).toEqual([]);
  });

  it('drops malformed items and logs without content', () => {
    const { calls, log } = capture();
    const carry = readCarry(
      { reviewCarry: { results: [null, { ...result, index: 'the secret' }, { ...result, index: 3, findings: 'the secret' }], skipped: [{ index: 'x', provider: 'the secret' }] } },
      log,
      's1',
    );
    expect(carry.results).toEqual([{ ...result, index: 3, findings: [] }]);
    expect(carry.skipped).toEqual([]);
    expect(readCarry({ reviewCarry: 'the secret' }, log)).toEqual({ results: [], skipped: [] });
    expect(calls.length).toBeGreaterThanOrEqual(3);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('contextAssignee', () => {
  it('reads a user or agent assignee from the run context', () => {
    const { calls, log } = capture();
    expect(contextAssignee({ task: { assignee: { kind: 'user', id: 'u1' } } }, log, 'r1')).toEqual({ kind: 'user', id: 'u1' });
    expect(contextAssignee({ task: { assignee: null } }, log, 'r1')).toBeNull();
    expect(contextAssignee({}, log, 'r1')).toBeNull();
    expect(calls).toEqual([]);
  });

  it('ignores a malformed assignee', () => {
    const { calls, log } = capture();
    expect(contextAssignee({ task: { assignee: { kind: 'user', id: 5, name: 'the secret' } } }, log, 'r1')).toBeNull();
    expect(contextAssignee({ task: { assignee: { kind: 'system' } } }, log, 'r1')).toBeNull();
    expect(calls).toHaveLength(2);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('storedJsonObject', () => {
  it('accepts an object and rejects anything else', () => {
    const { calls, log } = capture();
    expect(storedJsonObject({ choice: 'a' }, log, 'c', 's1')).toEqual({ choice: 'a' });
    expect(storedJsonObject(['the secret'], log, 'c', 's1')).toBeNull();
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});
