import { describe, expect, it } from 'vitest';
import { agentTiles } from './PinnedAgents';
import type { ChannelSummary, DirectoryAgent } from './types';

const agent = (id: string, name: string) => ({ id, slug: id, name, avatar: null, role: '', status: 'idle' }) as DirectoryAgent;
const dm = (id: string, agentId: string, lastMessageAt: string | null) =>
  ({
    id,
    kind: 'dm',
    lastMessageAt,
    members: [
      { kind: 'user', id: 'me' },
      { kind: 'agent', id: agentId },
    ],
    unread: 0,
    mentions: 0,
  }) as unknown as ChannelSummary;

const agents = [agent('guide', 'Guide'), agent('a1', 'Reviewer'), agent('a2', 'Planner')];

describe('agentTiles with the Guide', () => {
  it('keeps pinned agents in pin order and does not list the Guide twice', () => {
    const { tiles, recent } = agentTiles(['a1', 'guide'], agents, [dm('d1', 'guide', '2026-12-12T10:00:00Z')], 'me', 'guide');
    expect(recent).toBe(false);
    expect(tiles.map((x) => x.agent.id)).toEqual(['a1', 'guide']);
    expect(tiles[1]!.dm?.id).toBe('d1');
  });

  it('shows the Guide when nothing is pinned and nobody wrote to an agent yet', () => {
    const { tiles } = agentTiles([], agents, [], 'me', 'guide');
    expect(tiles.map((x) => x.agent.id)).toEqual(['guide']);
    expect(tiles[0]!.dm).toBeNull();
  });

  it('is unchanged without a Guide', () => {
    expect(agentTiles(['a2'], agents, [], 'me', null).tiles.map((x) => x.agent.id)).toEqual(['a2']);
  });

  it('keeps the other agents with a DM in the section after a pin (PLQ-794)', () => {
    const dms = [dm('d1', 'guide', '2026-12-12T10:00:00Z'), dm('d2', 'a1', '2026-12-12T11:00:00Z'), dm('d3', 'a2', '2026-12-12T12:00:00Z')];
    const before = agentTiles([], agents, dms, 'me', 'guide');
    expect(before.recent).toBe(true);
    expect(before.tiles.map((x) => x.agent.id)).toEqual(['guide', 'a2', 'a1']);
    const after = agentTiles(['a1'], agents, dms, 'me', 'guide');
    expect(after.recent).toBe(false);
    expect(after.tiles.map((x) => x.agent.id)).toEqual(['a1', 'guide', 'a2']);
    expect(after.tiles.map((x) => x.dm?.id)).toEqual(['d2', 'd1', 'd3']);
  });

  it('lists pinned agents first, then waiting and working agents, even without a DM (PLQ-719, PLQ-794)', () => {
    const live = [agent('guide', 'Guide'), { ...agent('w', 'Worker'), status: 'working' }, { ...agent('b', 'Blocked'), status: 'blocked' }, agent('a1', 'Reviewer')] as DirectoryAgent[];
    expect(agentTiles(['a1'], live, [], 'me', 'guide').tiles.map((x) => x.agent.id)).toEqual(['a1', 'b', 'w', 'guide']);
  });

  it('marks which tiles are pinned, so unpinning shows even when the agent stays in the list (PLQ-809)', () => {
    const { tiles } = agentTiles(['a1'], agents, [], 'me', 'guide');
    expect(tiles.map((x) => [x.agent.id, x.pinned])).toEqual([
      ['a1', true],
      ['guide', false],
    ]);
  });
});
