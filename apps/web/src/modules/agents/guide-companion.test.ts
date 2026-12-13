import { describe, expect, it } from 'vitest';
import { guideCompanionLook } from './GuideCompanionBridge';

const guide = { id: 'g1', name: 'Guide', avatar: '🧭', source: 'marketplace', sourceSlug: 'hive5-guide' };
const other = { id: 'a2', name: 'Reviewer', avatar: null, source: 'user', sourceSlug: null };
const dm = (agentId: string, unread: number, mentions = 0) => ({
  kind: 'dm' as const,
  unread,
  mentions,
  members: [
    { kind: 'user' as const, id: 'u1' },
    { kind: 'agent' as const, id: agentId },
  ],
});

describe('Guide companion look (PLQ-692)', () => {
  it('is the Guide name and avatar, with a dot only for an unread Guide DM', () => {
    expect(guideCompanionLook([other, guide], [dm('a2', 3)])).toEqual({ name: 'Guide', avatar: '🧭', attention: false });
    expect(guideCompanionLook([guide], [dm('g1', 0), dm('g1', 1)])).toEqual({ name: 'Guide', avatar: '🧭', attention: true });
    expect(guideCompanionLook([guide], [{ ...dm('g1', 2), kind: 'public' as const }])?.attention).toBe(false);
  });

  it('is nothing without a Guide', () => {
    expect(guideCompanionLook([other], [])).toBeNull();
    expect(guideCompanionLook(undefined, undefined)).toBeNull();
  });
});
