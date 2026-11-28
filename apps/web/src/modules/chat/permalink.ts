import type { Id } from '@hive/contracts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ChatPermalink {
  channelId: Id;
  /** the message itself (`?message=`), else the thread root (`?thread=`) */
  messageId: Id | null;
  threadId: Id | null;
  /** PLQ-407: tab of a DM (`?c=`) */
  conversationId: Id | null;
  search: { c?: Id; thread?: Id; message?: Id };
}

/**
 * A Hive5 link to a message or a DM tab: `/chat/<channel>?message=…` / `?thread=…` / `?c=…`, as a path
 * or as an absolute URL of this app (`origin`). A plain channel link is not a permalink.
 */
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
  if (!m || !UUID.test(m[1]!)) return null;
  const pick = (k: string) => {
    const v = url.searchParams.get(k);
    return v && UUID.test(v) ? v : null;
  };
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

/** The link is shown as its own address (pasted / autolinked), not under a label of the author. */
export function isBareLink(href: string, text: string): boolean {
  const norm = (s: string) => s.trim().replace(/\/$/, '');
  if (norm(text) === norm(href)) return true;
  try {
    return norm(decodeURI(href)) === norm(text);
  } catch {
    return false;
  }
}
