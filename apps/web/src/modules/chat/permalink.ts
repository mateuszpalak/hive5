import { isUuid, uuidOrNull, type Id } from '@hive/contracts';

export interface ChatPermalink {
  channelId: Id;
  messageId: Id | null;
  threadId: Id | null;
  conversationId: Id | null;
  search: { c?: Id; thread?: Id; message?: Id };
}

export function parsePermalink(href: string | undefined, origin: string): ChatPermalink | null {
  if (!href) return null;
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  const m = /^\/chat\/([^/]+)\/?$/.exec(url.pathname);
  if (!m || !isUuid(m[1]!)) return null;
  const pick = (k: string) => uuidOrNull(url.searchParams.get(k));
  const messageId = pick('message');
  const threadId = pick('thread');
  const conversationId = pick('c');
  if (!messageId && !threadId && !conversationId) return null;
  return {
    channelId: m[1]!,
    messageId: messageId ?? threadId,
    threadId,
    conversationId,
    search: { ...(conversationId ? { c: conversationId } : {}), ...(threadId ? { thread: threadId } : {}), ...(messageId ? { message: messageId } : {}) },
  };
}

export function isBareLink(href: string, text: string): boolean {
  const norm = (s: string) => s.trim().replace(/\/$/, '');
  if (norm(text) === norm(href)) return true;
  try {
    return norm(decodeURI(href)) === norm(text);
  } catch {
    return false;
  }
}
