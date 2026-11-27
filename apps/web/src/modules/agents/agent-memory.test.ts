import { describe, expect, it } from 'vitest';
import type { MemoryItem } from '@hive/contracts';
import { sortAgentMemories } from './AgentMemoryCard';

/** PLQ-414: owner-only agent memories (from before the change) come first — they need a decision. */
describe('sortAgentMemories', () => {
  const m = (id: string, visibility: 'owner' | 'team', createdAt: string): MemoryItem => ({ id, orgId: 'o', owner: { kind: 'agent', id: 'a' }, content: id, tags: [], createdAt, visibility });
  it('puts owner-only memories first, newest first within each group', () => {
    const sorted = sortAgentMemories([m('t-old', 'team', '2026-01-01'), m('o-old', 'owner', '2025-01-01'), m('t-new', 'team', '2026-06-01'), m('o-new', 'owner', '2025-06-01')]);
    expect(sorted.map((x) => x.id)).toEqual(['o-new', 'o-old', 't-new', 't-old']);
  });
});
