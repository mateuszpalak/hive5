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
  it('puts the Guide first among pinned agents and does not list it twice', () => {
    const { tiles, recent } = agentTiles(['a1', 'guide'], agents, [dm('d1', 'guide', '2026-12-12T10:00:00Z')], 'me', 'guide');
    expect(recent).toBe(false);
    expect(tiles.map((x) => x.agent.id)).toEqual(['guide', 'a1']);
    expect(tiles[0]!.dm?.id).toBe('d1');
  });

  it('shows the Guide when nothing is pinned and nobody wrote to an agent yet', () => {
    const { tiles } = agentTiles([], agents, [], 'me', 'guide');
    expect(tiles.map((x) => x.agent.id)).toEqual(['guide']);
    expect(tiles[0]!.dm).toBeNull();
  });

  it('is unchanged without a Guide', () => {
    expect(agentTiles(['a2'], agents, [], 'me', null).tiles.map((x) => x.agent.id)).toEqual(['a2']);
  });

  it('lists waiting and working agents first, even without a DM (PLQ-719)', () => {
    const live = [agent('guide', 'Guide'), { ...agent('w', 'Worker'), status: 'working' }, { ...agent('b', 'Blocked'), status: 'blocked' }, agent('a1', 'Reviewer')] as DirectoryAgent[];
    expect(agentTiles(['a1'], live, [], 'me', 'guide').tiles.map((x) => x.agent.id)).toEqual(['b', 'w', 'guide', 'a1']);
  });
});
