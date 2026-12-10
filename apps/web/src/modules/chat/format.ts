import type { Actor, Id } from '@hive/contracts';
import { compareText, formatDateParts } from '@/shell';
import type { AvatarStackMember } from '@/ui';
import { chatMessages } from './messages';
import type { ChannelSummary, ChatMessage, Directory } from './types';

const { t } = chatMessages;

export interface NameLookup {
  userName(id: Id): string;
  agentName(id: Id): string;
  actorName(a: Actor): string;
}

export function makeLookup(dir: Directory | undefined): NameLookup {
  const users = new Map((dir?.users ?? []).map((u) => [u.id, u]));
  const agents = new Map((dir?.agents ?? []).map((a) => [a.id, a]));
  const userName = (id: Id) => users.get(id)?.name ?? t('unknownUser');
  const agentName = (id: Id) => agents.get(id)?.name ?? t('agent');
  return {
    userName,
    agentName,
    actorName: (a) => (a.kind === 'system' ? 'Hive5' : a.kind === 'user' ? userName(a.id) : agentName(a.id)),
  };
}

export function isDirect(c: Pick<ChannelSummary, 'kind'>): boolean {
  return c.kind === 'dm' || c.kind === 'group_dm';
}

/** The participants of a DM other than me, in member order (the title and the stacked faces, PLQ-628). */
export function otherMembers(c: Pick<ChannelSummary, 'members'>, me: Id): { kind: 'user' | 'agent'; id: Id }[] {
  return (c.members ?? []).filter((m) => !(m.kind === 'user' && m.id === me));
}

/** PLQ-628: the faces of a group DM's other members (people and agents, without me), for `<AvatarStack>`. */
export function groupMembers(channel: ChannelSummary, me: Id, dir: Directory | undefined): AvatarStackMember[] {
  return otherMembers(channel, me).map((m) => {
    if (m.kind === 'agent') {
      const a = dir?.agents.find((x) => x.id === m.id);
      return { id: m.id, kind: 'agent', name: a?.name ?? t('agent'), src: a?.avatar ?? null, slug: a?.slug ?? null };
    }
    const u = dir?.users.find((x) => x.id === m.id);
    return { id: m.id, kind: 'user', name: u?.name ?? '?', src: u?.avatarUrl ?? null };
  });
}

/** "#name" for channels; other participants' names for DMs ("You" when talking to yourself). */
export function channelTitle(c: ChannelSummary, me: Id, lookup: NameLookup): string {
  if (!isDirect(c)) return c.name;
  const others = otherMembers(c, me);
  if (!others.length) return t('you');
  return others.map((m) => (m.kind === 'user' ? lookup.userName(m.id) : lookup.agentName(m.id))).join(', ');
}

/**
 * PLQ-627: agents answer here, so the composer bar carries the agent controls: a channel, a DM with an
 * agent, a group DM with an agent in it. A conversation of people only keeps the bar without them
 * (the owner, PLQ-627); an agent mentioned there answers as a guest for one message (D14).
 */
export function agentsAnswerIn(c: Pick<ChannelSummary, 'kind' | 'members'>): boolean {
  return !isDirect(c) || (c.members ?? []).some((m) => m.kind === 'agent');
}

/** The other participant of a 1:1 DM (for avatar/presence). */
export function dmPeer(c: ChannelSummary, me: Id): { kind: 'user' | 'agent'; id: Id } | null {
  if (c.kind !== 'dm') return null;
  return (c.members ?? []).find((m) => !(m.kind === 'user' && m.id === me)) ?? null;
}

const pad = (n: number) => String(n).padStart(2, '0');

export function timeLabel(iso: string): string {
  const d = new Date(iso);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function dayLabel(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  const key = dayKey(iso);
  if (key === dayKey(now.toISOString())) return t('today');
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (key === dayKey(y.toISOString())) return t('yesterday');
  return formatDateParts(d, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}),
  });
}

export function fullDateLabel(iso: string): string {
  return formatDateParts(iso, { dateStyle: 'full', timeStyle: 'short' });
}

export function replyLabel(n: number): string {
  return t('replies', { count: n });
}

const GROUP_MS = 5 * 60 * 1000;

export type ListRow = { type: 'day'; key: string; label: string } | { type: 'unread'; key: string } | { type: 'message'; key: string; message: ChatMessage; compact: boolean };

/** First message from someone else after `lastReadAt`: where the "New" divider goes. */
export function firstUnreadId(messages: ChatMessage[], me: Id, lastReadAt: string | null | undefined): Id | null {
  if (!lastReadAt) return null;
  const lastRead = Date.parse(lastReadAt);
  const m = messages.find((x) => !x.pending && Date.parse(x.createdAt) > lastRead && !(x.author.kind === 'user' && x.author.id === me));
  return m?.id ?? null;
}

/**
 * Flatten messages into rows: day dividers, a "New" divider before `unreadFromId` and compact
 * rows for consecutive messages of the same author within 5 minutes.
 */
export function buildRows(messages: ChatMessage[], opts: { unreadFromId?: Id | null; now?: Date } = {}): ListRow[] {
  const rows: ListRow[] = [];
  let prev: ChatMessage | null = null;
  for (const m of messages) {
    const day = dayKey(m.createdAt);
    const newDay = !prev || dayKey(prev.createdAt) !== day;
    if (newDay) rows.push({ type: 'day', key: `day-${day}`, label: dayLabel(m.createdAt, opts.now) });
    const unreadHere = !!opts.unreadFromId && m.id === opts.unreadFromId;
    if (unreadHere) rows.push({ type: 'unread', key: 'unread' });
    const compact =
      !!prev &&
      !newDay &&
      !unreadHere &&
      m.author.kind !== 'system' &&
      prev.author.kind === m.author.kind &&
      prev.author.id === m.author.id &&
      !prev.deletedAt &&
      // a reply also sent to the channel is its own group (else it reads as the previous message's next line)
      (prev.threadId ?? null) === (m.threadId ?? null) &&
      Date.parse(m.createdAt) - Date.parse(prev.createdAt) < GROUP_MS;
    rows.push({ type: 'message', key: m.id, message: m, compact });
    prev = m;
  }
  return rows;
}

/** One day of the list: its label and the rows under it (PLQ-625). The label sticks only inside its own day, so the next day's label pushes it away instead of piling on top of it. */
export interface DayGroup {
  key: string;
  label: string | null;
  rows: Exclude<ListRow, { type: 'day' }>[];
}

/** Split `buildRows` output at each day row. Rows before the first day row (none today) get a group without a label. */
export function groupByDay(rows: ListRow[]): DayGroup[] {
  const groups: DayGroup[] = [];
  for (const row of rows) {
    if (row.type === 'day') {
      groups.push({ key: row.key, label: row.label, rows: [] });
      continue;
    }
    let current = groups.at(-1);
    if (!current) {
      current = { key: 'day-none', label: null, rows: [] };
      groups.push(current);
    }
    current.rows.push(row);
  }
  return groups;
}

export function sortChannels(list: ChannelSummary[]): ChannelSummary[] {
  return [...list].sort((a, b) => (a.isDefault === b.isDefault ? compareText(a.name, b.name) : a.isDefault ? -1 : 1));
}

export function sortDirect(list: ChannelSummary[]): ChannelSummary[] {
  return [...list].sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt));
}

/** Badge total: mentions everywhere + every unread message in direct conversations. */
export function badgeTotal(list: ChannelSummary[]): number {
  return list.reduce((sum, c) => sum + (isDirect(c) ? Math.max(c.unread, c.mentions) : c.mentions), 0);
}

/** Split a ts_headline snippet on <mark>…</mark> into safe text parts. */
export function snippetParts(snippet: string): { text: string; mark: boolean }[] {
  const out: { text: string; mark: boolean }[] = [];
  const re = /<mark>([\s\S]*?)<\/mark>/g;
  let last = 0;
  for (const m of snippet.matchAll(re)) {
    if (m.index! > last) out.push({ text: snippet.slice(last, m.index), mark: false });
    out.push({ text: m[1]!, mark: true });
    last = m.index! + m[0].length;
  }
  if (last < snippet.length) out.push({ text: snippet.slice(last), mark: false });
  return out;
}
