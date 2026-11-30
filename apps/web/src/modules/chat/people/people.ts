import type { AgentStatus, Id, OrgMemberProfile, OrgRole, PresenceStatus } from '@hive/contracts';
import { foldText } from '@/shell';
import { dmPeer } from '../format';
import type { ChannelSummary, DirectoryAgent } from '../types';

/**
 * PLQ-498: one row of the Chat → People list. People come from the org's
 * member list, agents from the chat directory; both are what every member of the org may already
 * see (the same lists feed @mentions and "New message").
 */
export type PersonRow = {
  kind: 'user';
  id: Id;
  name: string;
  /** e-mail: searched, shown under the name when there is no title */
  handle: string;
  title: string;
  role: OrgRole;
  avatar: string | null;
  presence: PresenceStatus;
};

export type AgentRow = {
  kind: 'agent';
  id: Id;
  name: string;
  /** the @slug */
  handle: string;
  title: string;
  avatar: string | null;
  slug: string;
  status: AgentStatus;
};

export type PeopleRow = PersonRow | AgentRow;

const PRESENCE_RANK: Record<PresenceStatus, number> = { online: 0, away: 1, offline: 2 };
/** an agent is always reachable; the ones at work right now come first, like people online */
const AGENT_RANK: Record<AgentStatus, number> = { working: 0, blocked: 0, idle: 1, done: 1 };

const rank = (r: PeopleRow) => (r.kind === 'user' ? PRESENCE_RANK[r.presence] : AGENT_RANK[r.status]);

const isAgentStatus = (s: string): s is AgentStatus => s === 'working' || s === 'blocked' || s === 'idle' || s === 'done';

/** online (or working) first, then by name in the UI language's collation */
export function sortRows<T extends PeopleRow>(rows: readonly T[], compare: (a: string, b: string) => number): T[] {
  return [...rows].sort((a, b) => rank(a) - rank(b) || compare(a.name, b.name) || a.id.localeCompare(b.id));
}

/** name, e-mail / @handle and title; case- and diacritics-insensitive ("lukasz" finds "Łukasz") */
export function matchesQuery(row: PeopleRow, query: string): boolean {
  const words = foldText(query).trim().replace(/^@/, '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const hay = foldText([row.name, row.handle, row.title].join(' '));
  return words.every((w) => hay.includes(w));
}

export function personRows(members: readonly OrgMemberProfile[], me: Id, presence: (userId: Id) => PresenceStatus): PersonRow[] {
  return members
    .filter((m) => m.userId !== me)
    .map((m) => ({
      kind: 'user' as const,
      id: m.userId,
      name: m.user.name,
      handle: m.user.email,
      title: m.user.title ?? '',
      role: m.role,
      avatar: m.user.avatarUrl,
      presence: presence(m.userId),
    }));
}

export function agentRows(agents: readonly DirectoryAgent[]): AgentRow[] {
  return agents.map((a) => ({
    kind: 'agent' as const,
    id: a.id,
    name: a.name,
    handle: a.slug,
    title: a.role,
    avatar: a.avatar,
    slug: a.slug,
    status: isAgentStatus(a.status) ? a.status : 'idle',
  }));
}

/** the two groups of the page, filtered by the search box and sorted */
export function groupRows(people: readonly PersonRow[], agents: readonly AgentRow[], query: string, compare: (a: string, b: string) => number): { people: PersonRow[]; agents: AgentRow[] } {
  return {
    people: sortRows(
      people.filter((r) => matchesQuery(r, query)),
      compare,
    ),
    agents: sortRows(
      agents.filter((r) => matchesQuery(r, query)),
      compare,
    ),
  };
}

/** my existing one-to-one DM with the person or agent (opened without a round trip), if any */
export function existingDm(channels: readonly ChannelSummary[] | undefined, me: Id, target: { kind: 'user' | 'agent'; id: Id }): ChannelSummary | null {
  return (
    channels?.find((c) => {
      const peer = dmPeer(c, me);
      return !c.archivedAt && peer?.kind === target.kind && peer.id === target.id;
    }) ?? null
  );
}
