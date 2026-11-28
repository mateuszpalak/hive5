import { describe, expect, it } from 'vitest';
import { channelRouterSettings, isRouterPass, mayBecomeRouterPass, messageRouting, normalizeRouterTopics } from './channel-router.ts';

describe('channel router settings (idea F3)', () => {
  it('defaults to off for missing or broken values', () => {
    expect(channelRouterSettings(null)).toEqual({ enabled: false, maxPerHour: 6, topics: {} });
    expect(channelRouterSettings({ enabled: 'yes', maxPerHour: 1000, topics: [] })).toEqual({ enabled: false, maxPerHour: 30, topics: {} });
    expect(channelRouterSettings({ enabled: true, maxPerHour: 2, topics: { a: ['  Testy ', 'testy', 3, ''] } })).toEqual({ enabled: true, maxPerHour: 2, topics: { a: ['Testy'] } });
  });

  it('bounds topics', () => {
    expect(normalizeRouterTopics(Array.from({ length: 20 }, (_, i) => `t${i}`))).toHaveLength(12);
    expect(normalizeRouterTopics(['x'.repeat(60)])[0]).toHaveLength(40);
  });

  it('reads routing metadata and the pass token', () => {
    expect(messageRouting({ routed: { score: 0.7, reason: 'r', decisionId: 'd' } })).toEqual({ score: 0.7, reason: 'r', decisionId: 'd' });
    expect(messageRouting({ routed: { score: '0.7' } })).toBeNull();
    expect(isRouterPass('**[PASS]**')).toBe(true);
    expect(isRouterPass('Pass')).toBe(false);
    expect(mayBecomeRouterPass('[')).toBe(true);
    expect(mayBecomeRouterPass('[PASSWORD')).toBe(false);
  });
});
