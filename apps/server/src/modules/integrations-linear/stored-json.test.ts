import { describe, expect, it } from 'vitest';
import { storedLinearContext, storedLinearObject } from './stored-json.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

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
