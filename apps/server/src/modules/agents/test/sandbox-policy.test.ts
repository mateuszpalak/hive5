import { describe, expect, it } from 'vitest';
import { readOnlyToolNames } from '../sandbox-policy.ts';

describe('session policy', () => {
  it('allows only read-only tools without asking', () => {
    expect(readOnlyToolNames([{ name: 'search_knowledge', readOnly: true }, { name: 'create_task' }])).toEqual(['mcp__hive__search_knowledge']);
  });
});
