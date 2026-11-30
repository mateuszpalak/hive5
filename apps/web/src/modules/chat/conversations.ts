import type { ChatConversation, Id } from '@hive/contracts';
import { chatMessages } from './messages';
import type { ConversationList } from './types';

/** PLQ-407: the existing history of a DM is the first tab. */
export const mainTabLabel = (): string => chatMessages.t('mainTab');

export function conversationLabel(c: Pick<ChatConversation, 'title'>): string {
  return c.title.trim() || chatMessages.t('untitledTab');
}

/** Unread of the tab on screen (null = the main tab). */
export function tabUnread(list: ConversationList | undefined, conversationId: Id | null): { unread: number; mentions: number; lastReadAt: string | null } {
  if (!list) return { unread: 0, mentions: 0, lastReadAt: null };
  if (!conversationId) return list.main;
  const c = list.conversations.find((x) => x.id === conversationId);
  return c ? { unread: c.unread, mentions: c.mentions, lastReadAt: c.lastReadAt } : { unread: 0, mentions: 0, lastReadAt: null };
}

/** ⌘⌥1–9: the n-th tab on the bar (1 = "Main"); undefined = no such tab. */
export function tabAt(openIds: Id[], n: number): Id | null | undefined {
  if (n === 1) return null;
  return openIds[n - 2];
}

/** After closing `closedId`: the tab to its left (or the main tab). */
export function tabAfterClose(openIds: Id[], closedId: Id): Id | null {
  const i = openIds.indexOf(closedId);
  if (i <= 0) return null;
  return openIds[i - 1] ?? null;
}
