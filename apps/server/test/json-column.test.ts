import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { decodeJsonArray, decodeJsonColumn } from '../src/core/json-column.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

const schema = z.object({ name: z.string(), count: z.number() });

describe('decodeJsonColumn', () => {
  it('returns the decoded value and logs nothing for a valid row', () => {
    const { calls, log } = capture();
    expect(decodeJsonColumn(schema.nullable(), { name: 'a', count: 1 }, null, { log, column: 't.c', rowId: 'r1' })).toEqual({ name: 'a', count: 1 });
    expect(calls).toEqual([]);
  });

  it('returns the fallback for a malformed row and logs where, not what', () => {
    const { calls, log } = capture();
    const out = decodeJsonColumn(schema.nullable(), { name: 'the secret value', count: 'the other secret' }, null, { log, column: 't.c', rowId: 'r1' });
    expect(out).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.obj).toEqual({ column: 't.c', rowId: 'r1', issues: [{ path: 'count', code: 'invalid_type' }] });
    expect(JSON.stringify(calls)).not.toContain('secret');
  });

  it('treats a non-object row as malformed', () => {
    const { calls, log } = capture();
    expect(decodeJsonColumn(schema.or(z.literal('fallback')), 'the secret', 'fallback', { log, column: 't.c' })).toBe('fallback');
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('decodeJsonArray', () => {
  it('keeps valid items, drops malformed ones and logs only their positions', () => {
    const { calls, log } = capture();
    const out = decodeJsonArray(schema, [{ name: 'a', count: 1 }, { name: 'the secret' }, null, { name: 'b', count: 2 }], { log, column: 't.c', rowId: 7 });
    expect(out).toEqual([
      { name: 'a', count: 1 },
      { name: 'b', count: 2 },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.obj).toMatchObject({ column: 't.c', rowId: 7, dropped: 2 });
    expect(JSON.stringify(calls)).not.toContain('secret');
  });

  it('reads a missing value as empty without logging and a non-array as empty with a log', () => {
    const { calls, log } = capture();
    expect(decodeJsonArray(schema, undefined, { log, column: 't.c' })).toEqual([]);
    expect(decodeJsonArray(schema, null, { log, column: 't.c' })).toEqual([]);
    expect(calls).toEqual([]);
    expect(decodeJsonArray(schema, { name: 'the secret' }, { log, column: 't.c' })).toEqual([]);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});
