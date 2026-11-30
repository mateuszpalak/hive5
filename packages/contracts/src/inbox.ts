import type { Id, IsoDate, OrgRole } from './domain.ts';
import type { ServerLocale } from './server-messages.ts';

/**
 * PLAN §15.1 p.9: Inbox: a dashboard tab with filters. Every item has a STABLE
 * `conversationId` (several events of one thread collapse into one item) and is answered in place
 * from the details panel. Modules contribute items like they do for the dashboard.
 */

export type InboxItemKind = 'mention' | 'dm' | 'thread_reply' | 'decision' | 'agent_activity' | 'reminder' | 'draft';
export const INBOX_ITEM_KINDS = ['mention', 'dm', 'thread_reply', 'decision', 'agent_activity', 'reminder', 'draft'] as const satisfies readonly InboxItemKind[];

/** Filter tabs; `project` is combined with `projectId` in the query. */
export type InboxFilter = 'all' | 'mentions' | 'threads' | 'needs_action' | 'agent_activity' | 'reminders' | 'drafts' | 'project';
export const INBOX_FILTERS = ['all', 'mentions', 'threads', 'needs_action', 'agent_activity', 'reminders', 'drafts', 'project'] as const satisfies readonly InboxFilter[];

export const INBOX_FILTER_LABELS: Record<InboxFilter, string> = {
  all: 'All',
  mentions: 'Mentions',
  threads: 'Threads',
  needs_action: 'Needs a decision',
  agent_activity: 'Agent activity',
  reminders: 'Reminders',
  drafts: 'Drafts',
  project: 'Project',
};

/** Filter tags an item of a kind carries by default (`needs_action` is added from the flag). */
export const INBOX_KIND_TAGS: Record<InboxItemKind, InboxFilter[]> = {
  mention: ['mentions'],
  dm: ['mentions'],
  thread_reply: ['threads'],
  decision: ['needs_action'],
  agent_activity: ['agent_activity'],
  reminder: ['reminders'],
  draft: ['drafts'],
};

/** Stable conversation ids: the same thing always maps to the same id. */
export const inboxConversationId = {
  channel: (channelId: Id) => `channel:${channelId}`,
  thread: (channelId: Id, threadId: Id) => `thread:${channelId}:${threadId}`,
  workflowGate: (runId: Id, nodeId: string) => `workflow:${runId}:${nodeId}`,
  approval: (approvalId: Id) => `approval:${approvalId}`,
  handoff: (handoffId: Id) => `handoff:${handoffId}`,
  agentRun: (runId: Id) => `run:${runId}`,
  reminder: (reminderId: Id) => `reminder:${reminderId}`,
  draft: (channelId: Id, threadId: Id | null) => (threadId ? `draft:${channelId}:${threadId}` : `draft:${channelId}`),
};

/** How the details panel replies in place. */
export type InboxReplyTarget = { kind: 'message'; channelId: Id; threadId: Id | null } | { kind: 'decision'; ref: Record<string, string> } | { kind: 'none' };

export interface InboxItem {
  /** stable per item (kind + id); equals conversationId unless one conversation has several kinds */
  id: string;
  conversationId: string;
  kind: InboxItemKind;
  /** filter tabs this item appears in (besides `all`) */
  tags: InboxFilter[];
  title: string;
  preview: string;
  /** in-app link to open the source */
  link: string;
  at: IsoDate;
  unread: boolean;
  needsAction: boolean;
  projectId: Id | null;
  channelId?: Id | null;
  threadId?: Id | null;
  messageId?: Id | null;
  from?: { kind: 'user' | 'agent' | 'system'; id?: Id; name: string } | null;
  reply: InboxReplyTarget;
  /** module-specific identifiers for actions (same shape as DashboardDecision.ref) */
  ref?: Record<string, string>;
}

export interface InboxQuery {
  orgId: Id;
  userId: Id;
  role: OrgRole;
  filter: InboxFilter;
  projectId: Id | null;
  /** only items older than this (pagination) */
  before?: IsoDate | null;
  limit: number;
  /** PLQ-490 (D42): the viewer's language for the titles the server writes (absent = English) */
  locale?: ServerLocale;
}

export interface InboxContributor {
  /** module id (a failing contributor never breaks the inbox) */
  id: string;
  collect(query: InboxQuery): Promise<InboxItem[]>;
}

export interface InboxService {
  register(contributor: InboxContributor): void;
}

export interface InboxResponse {
  items: InboxItem[];
  /** unread count per filter tab */
  counts: Partial<Record<InboxFilter, number>>;
  nextBefore: IsoDate | null;
  unavailable: string[];
}

/** Merge contributions: one item per id (latest wins), newest first. */
export function mergeInboxItems(lists: readonly InboxItem[][]): InboxItem[] {
  const byId = new Map<string, InboxItem>();
  for (const list of lists) {
    for (const item of list) {
      const prev = byId.get(item.id);
      if (!prev || prev.at < item.at) byId.set(item.id, item);
    }
  }
  return [...byId.values()].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

export function inboxItemMatches(item: InboxItem, filter: InboxFilter, projectId: Id | null): boolean {
  if (filter === 'project') return projectId !== null && item.projectId === projectId;
  if (projectId !== null && item.projectId !== null && item.projectId !== projectId) return false;
  if (filter === 'all') return true;
  if (filter === 'needs_action') return item.needsAction;
  return item.tags.includes(filter);
}
