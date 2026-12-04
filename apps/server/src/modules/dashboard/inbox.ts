import {
  INBOX_FILTERS,
  INBOX_KIND_TAGS,
  inboxConversationId,
  inboxItemMatches,
  type DashboardDecision,
  type Id,
  type InboxCountResponse,
  type InboxFilter,
  type InboxItem,
  type InboxItemKind,
  type InboxResponse,
  type IsoDate,
  type Reminder,
  type ServerLocale,
} from '@hive/contracts';
import { renderServerMessage, sm } from '../../sdk.ts';
import { plainText, stripMentionMarkup } from './text.ts';

/**
 * Pure part of the inbox (PLAN §15.1 p.9): turning dashboard decisions and local rows into inbox
 * items, collapsing one conversation into one item, applying the person's read/done/snooze state,
 * filtering, counting and paging. No I/O. See `inbox-sources.ts` and `inbox-repo.ts`.
 */

export interface InboxItemState {
  itemId: string;
  readAt: IsoDate | null;
  doneAt: IsoDate | null;
  snoozedUntil: IsoDate | null;
}

/** When two sources describe the same conversation the stronger kind wins. */
const KIND_PRIORITY: Record<InboxItemKind, number> = {
  decision: 6,
  mention: 5,
  dm: 4,
  reminder: 3,
  thread_reply: 2,
  agent_decision: 1,
  agent_activity: 1,
  draft: 0,
};

const DECISION_KINDS_AS_CHAT = new Set<DashboardDecision['kind']>(['mention', 'dm']);
/** decisions an agent asks for (its name is the sender; tagged as agent activity) */
const AGENT_DECISION_KINDS = new Set<DashboardDecision['kind']>(['tool_approval', 'instructions_proposal', 'limit_pause', 'chain_brake', 'plan', 'flow_budget']);

export function messageLink(channelId: Id, messageId: Id, threadId: Id | null | undefined): string {
  return threadId ? `/chat/${channelId}?message=${messageId}&thread=${threadId}` : `/chat/${channelId}?message=${messageId}`;
}

/**
 * A dashboard decision as an inbox item. Mentions and DMs become conversations (a mention in a
 * channel is answered in its thread); everything else is a `decision` that needs action and keeps
 * the dashboard `ref` (+ `decisionKind`) so the web can approve / reject in place.
 */
export function decisionToItem(d: DashboardDecision, dmChannels: ReadonlySet<Id> = new Set()): InboxItem {
  const from = d.from
    ? {
        kind: AGENT_DECISION_KINDS.has(d.kind) ? ('agent' as const) : ('user' as const),
        name: d.from,
      }
    : null;
  if (DECISION_KINDS_AS_CHAT.has(d.kind) && d.ref['channelId'] && d.ref['messageId']) {
    const channelId = d.ref['channelId'];
    const messageId = d.ref['messageId'];
    const threadId = d.ref['threadId'] ?? null;
    const isDmChannel = d.kind === 'dm' || dmChannels.has(channelId);
    // DM at the top level → the channel; a channel mention → the thread of the mentioned message
    const conversationId = threadId ? inboxConversationId.thread(channelId, threadId) : isDmChannel ? inboxConversationId.channel(channelId) : inboxConversationId.thread(channelId, messageId);
    const replyThread = threadId ?? (isDmChannel ? null : messageId);
    const kind: InboxItemKind = d.kind === 'mention' ? 'mention' : 'dm';
    return {
      id: conversationId,
      conversationId,
      kind,
      tags: [...INBOX_KIND_TAGS[kind], ...(replyThread ? (['threads'] as InboxFilter[]) : [])],
      title: d.title,
      preview: plainText(d.detail ?? ''),
      link: d.link,
      at: d.createdAt,
      unread: true,
      needsAction: false,
      projectId: d.projectId ?? null,
      channelId,
      threadId: replyThread,
      messageId,
      from,
      reply: { kind: 'message', channelId, threadId: replyThread },
      ref: d.ref,
    };
  }
  const conversationId =
    (d.kind === 'workflow_gate' || d.kind === 'workflow_review' || d.kind === 'human_task') && d.ref['runId'] && d.ref['nodeId']
      ? inboxConversationId.workflowGate(d.ref['runId'], d.ref['nodeId'])
      : d.kind === 'tool_approval' && d.ref['approvalId']
        ? inboxConversationId.approval(d.ref['approvalId'])
        : d.kind === 'handoff' && d.ref['handoffId']
          ? inboxConversationId.handoff(d.ref['handoffId'])
          : `decision:${d.key}`;
  const ref = { ...d.ref, decisionKind: d.kind };
  return {
    id: conversationId,
    conversationId,
    kind: 'decision',
    tags: [...INBOX_KIND_TAGS.decision, ...(AGENT_DECISION_KINDS.has(d.kind) ? (['agent_activity'] as InboxFilter[]) : [])],
    title: d.title,
    preview: stripMentionMarkup(d.detail ?? ''),
    link: d.link,
    at: d.createdAt,
    unread: true,
    needsAction: true,
    projectId: d.projectId ?? null,
    from,
    reply: { kind: 'decision', ref },
    ref,
  };
}

/** A fired reminder as an inbox item (answered in the thread of the message it points at). */
export function reminderToItem(r: Reminder, projectId: Id | null = null, locale: ServerLocale = 'en'): InboxItem {
  const reminder = renderServerMessage(locale, sm('notify.reminder'));
  const conversationId = inboxConversationId.reminder(r.id);
  const base = {
    id: conversationId,
    conversationId,
    kind: 'reminder' as const,
    tags: [...INBOX_KIND_TAGS.reminder],
    at: r.firedAt ?? r.remindAt,
    unread: true,
    needsAction: false,
    projectId,
    ref: { reminderId: r.id },
  };
  if (r.target.kind === 'message') {
    const t = r.target;
    const thread = t.threadId ?? t.messageId;
    const p = r.preview;
    const title = renderServerMessage(
      locale,
      p ? (p.channelName ? sm('card.reminderFromIn', { name: p.authorName, channel: p.channelName }) : sm('notify.reminderFrom', { name: p.authorName })) : sm('card.reminderMessage'),
    );
    return {
      ...base,
      title,
      preview: [r.note, r.preview?.excerpt].filter(Boolean).join(': '),
      link: r.preview?.link ?? messageLink(t.channelId, t.messageId, t.threadId),
      channelId: t.channelId,
      threadId: thread,
      messageId: t.messageId,
      from: { kind: 'system', name: reminder },
      reply: { kind: 'message', channelId: t.channelId, threadId: thread },
    };
  }
  return {
    ...base,
    title: r.note.split('\n')[0]!.slice(0, 140) || reminder,
    preview: r.note,
    link: `/dashboard?tab=inbox&item=${encodeURIComponent(conversationId)}`,
    from: { kind: 'system', name: reminder },
    reply: { kind: 'none' },
  };
}

/**
 * Collapse items with the same id: the strongest kind keeps its shape, the newest activity wins
 * `at` / `preview`, tags are united and `needsAction` / `unread` are OR-ed.
 */
export function collapseItems(lists: readonly InboxItem[][]): InboxItem[] {
  const byId = new Map<string, InboxItem>();
  for (const list of lists) {
    for (const item of list) {
      const prev = byId.get(item.id);
      if (!prev) {
        byId.set(item.id, { ...item, tags: [...new Set(item.tags)] });
        continue;
      }
      const strong = KIND_PRIORITY[item.kind] > KIND_PRIORITY[prev.kind] ? item : prev;
      const newest = item.at > prev.at ? item : prev;
      byId.set(item.id, {
        ...strong,
        at: newest.at,
        preview: newest.preview || strong.preview,
        tags: [...new Set([...prev.tags, ...item.tags])],
        needsAction: prev.needsAction || item.needsAction,
        unread: prev.unread || item.unread,
      });
    }
  }
  return [...byId.values()].sort(byNewest);
}

export function byNewest(a: InboxItem, b: InboxItem): number {
  return a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * Apply the person's state. Hidden: done (and nothing newer since), snoozed until later. Unread:
 * the source says so AND nothing marked it read after its latest activity. Drafts are never unread.
 */
export function applyState(items: readonly InboxItem[], states: ReadonlyMap<string, InboxItemState>, now: Date = new Date()): InboxItem[] {
  const nowMs = now.getTime();
  const ms = (iso: IsoDate | null | undefined) => (iso ? Date.parse(iso) : NaN);
  const out: InboxItem[] = [];
  for (const item of items) {
    const s = states.get(item.id);
    const at = ms(item.at);
    const snooze = ms(s?.snoozedUntil);
    const read = ms(s?.readAt);
    if (snooze > nowMs) continue;
    // done hides the item until it has newer activity (a decision leaves once its source drops it)
    if (ms(s?.doneAt) >= at) continue;
    const readLater = read >= at;
    // a snooze that ran out resurfaces the item as unread, even if it was read before
    const resurfaced = snooze <= nowMs && !(read >= snooze);
    out.push({
      ...item,
      unread: item.kind !== 'draft' && (resurfaced || (item.unread && !readLater)),
    });
  }
  return out;
}

export function countUnread(items: readonly InboxItem[], projectId: Id | null): Partial<Record<InboxFilter, number>> {
  const counts: Partial<Record<InboxFilter, number>> = {};
  for (const f of INBOX_FILTERS) {
    if (f === 'project' && projectId === null) continue;
    counts[f] = items.filter((i) => (i.unread || (f === 'needs_action' && i.needsAction)) && inboxItemMatches(i, f, projectId)).length;
  }
  return counts;
}

/** The Inbox tab's counter: items that are unread or need action (each once), in the project scope. */
export function countBadge(items: readonly InboxItem[], projectId: Id | null): InboxCountResponse {
  const shown = items.filter((i) => inboxItemMatches(i, 'all', projectId));
  return {
    count: shown.filter((i) => i.unread || i.needsAction).length,
    unread: shown.filter((i) => i.unread).length,
    needsAction: shown.filter((i) => i.needsAction).length,
  };
}

/** Filter, count and page the aggregated items into the API response. */
export function buildResponse(
  items: readonly InboxItem[],
  opts: {
    filter: InboxFilter;
    projectId: Id | null;
    before?: IsoDate | null;
    limit: number;
    unavailable: string[];
  },
): InboxResponse {
  const visible = items.filter((i) => inboxItemMatches(i, opts.filter, opts.projectId));
  const after = opts.before ? visible.filter((i) => i.at < opts.before!) : visible;
  const page = after.slice(0, opts.limit);
  return {
    items: page,
    counts: countUnread(items, opts.projectId),
    nextBefore: after.length > page.length && page.length ? page[page.length - 1]!.at : null,
    unavailable: opts.unavailable,
  };
}
