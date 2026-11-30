import type { Id } from '@hive/contracts';
import type { NameLookup } from './format';
import type { ChatMessage } from './types';
import { chatMessages } from './messages';

export interface UnseenSummary {
  count: number;
  /** one of them mentions me (attribution mentions of automations do not count) */
  mentionsMe: boolean;
  /** authors, newest first */
  authors: string[];
}

/** What arrived below while I was reading higher up (`ids` in arrival order). */
export function summarizeUnseen(messages: ChatMessage[], ids: readonly Id[], me: Id, lookup: Pick<NameLookup, 'actorName'>): UnseenSummary {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const list = ids.map((id) => byId.get(id)).filter((m): m is ChatMessage => !!m && !m.deletedAt);
  const authors: string[] = [];
  for (const m of [...list].reverse()) {
    const name = lookup.actorName(m.author);
    if (!authors.includes(name)) authors.push(name);
  }
  return { count: list.length, mentionsMe: list.some((m) => m.mentions.some((x) => x.kind === 'user' && x.id === me && !x.auto)), authors };
}

/** "1 new message" / „1 nowa wiadomość · 3 nowe wiadomości · 5 nowych wiadomości” */
export function newMessagesLabel(n: number): string {
  return chatMessages.t('newMessages', { count: n });
}

/** Accessible name of the "To the newest" button: how many, from whom, a mention of me. */
export function jumpLabel(s: UnseenSummary): string {
  const { t } = chatMessages;
  if (!s.count) return t('jump.none');
  const from = s.authors.length ? t('jump.from', { names: `${s.authors.slice(0, 3).join(', ')}${s.authors.length > 3 ? t('jump.others', { count: s.authors.length - 3 }) : ''}` }) : '';
  return t('jump.count', { count: newMessagesLabel(s.count), from, mention: s.mentionsMe ? t('jump.mention') : '' });
}
