import { describe, expect, it } from 'vitest';
import { canonicalJson, jsonObjectSchema, toJson, toJsonObject } from './json.ts';

interface Provenance {
  kind: 'manual' | 'webhook';
  by?: string;
  tags: string[];
  nested: { at: string | null };
}

describe('json helpers', () => {
  it('passes a JSON-shaped interface through unchanged', () => {
    const value: Provenance = { kind: 'manual', tags: ['a'], nested: { at: null } };
    expect(toJsonObject(value)).toBe(value);
    expect(toJson([value])).toEqual([value]);
  });

  it('rejects values that are not JSON at compile time', () => {
    // @ts-expect-error a Date is not JSON
    toJsonObject({ at: new Date(0) });
    // @ts-expect-error a function is not JSON
    toJsonObject({ run: () => 1 });
    // @ts-expect-error a Map is not JSON
    toJson(new Map<string, string>());
    expect(true).toBe(true);
  });

  it('validates JSON objects', () => {
    expect(jsonObjectSchema.safeParse({ a: [1, 'x', null, { b: true }] }).success).toBe(true);
    expect(jsonObjectSchema.safeParse([1]).success).toBe(false);
    expect(jsonObjectSchema.safeParse({ a: undefined }).success).toBe(false);
  });
});

describe('canonicalJson', () => {
  it('ignores object key order at every depth, as Postgres jsonb reorders keys', () => {
    const editor = { id: 'n', kind: 'agent', label: 'A', position: { x: 1, y: 2 }, config: { prompt: 'p', agentId: 'a' } };
    const stored = { id: 'n', kind: 'agent', label: 'A', config: { agentId: 'a', prompt: 'p' }, position: { y: 2, x: 1 } };
    expect(canonicalJson(editor)).toBe(canonicalJson(stored));
  });

  it('keeps array order and drops undefined fields like JSON.stringify', () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }));
    expect(canonicalJson({ a: 1 })).not.toBe(canonicalJson({ a: 2 }));
  });
});
