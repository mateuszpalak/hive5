import type { Id, Message } from '@hive/contracts';
import { compareText } from '@/shell';
import { dashboardMessages } from './messages';

/** "Ask an agent": who to ask by default, what to send, and how far the request got. */

export interface AskAgent {
  id: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  knowledgeScope?: { kind: 'org' } | { kind: 'project'; projectId: Id };
  invocationPolicy?: { mode: string };
  disabledAt?: string | null;
}

/** agents the person can ask from the dashboard (switched off or closed to chat → not offered) */
export function askableAgents(list: AskAgent[]): AskAgent[] {
  return list.filter((a) => !a.disabledAt && a.invocationPolicy?.mode !== 'nobody').sort((a, b) => compareText(a.name, b.name));
}

/** default agent: the last one asked, else one working on the chosen project, else the first by name */
export function defaultAgent(list: AskAgent[], lastId: Id | undefined, projectId: Id | null): AskAgent | null {
  const last = lastId ? list.find((a) => a.id === lastId) : undefined;
  if (last) return last;
  const inProject = projectId ? list.find((a) => a.knowledgeScope?.kind === 'project' && a.knowledgeScope.projectId === projectId) : undefined;
  return inProject ?? list[0] ?? null;
}

/**
 * The "/" that puts the cursor in the composer: the typed character "/" (layouts that need Shift for it
 * still work), or the Slash key without Shift on layouts where it types something else. No ⌘, Ctrl or ⌥
 * (⌘/ is the shortcuts help), and Shift+Slash on a US layout ("?") is not it.
 */
export function isAskKey(e: Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey) return false;
  return e.key === '/' || (e.code === 'Slash' && !e.shiftKey);
}

/**
 * The message sent to the agent. A DM has no project of its own, so a chosen project travels as a short
 * context line under the request (the tab still takes its title from the request's first line).
 */
export function askBody(text: string, projectName: string | null): string {
  const body = text.trim();
  return projectName ? `${body}\n\n${dashboardMessages.t('ask.project', { name: projectName })}` : body;
}

export type AskStatus = 'sending' | 'sent' | 'working' | 'done' | 'failed';

export interface AskProgress {
  /** local id of the request (the message's clientId) */
  id: string;
  agentId: Id;
  agentName: string;
  text: string;
  status: AskStatus;
  channelId?: Id;
  conversationId?: Id;
  messageId?: Id;
  /** the agent's reply message (placeholder while it works) */
  replyId?: Id;
  /** a tool the agent is using right now */
  activity?: string | null;
  /** short excerpt of the answer, or why it did not start */
  note?: string;
}

export const askLink = (p: Pick<AskProgress, 'channelId' | 'conversationId'>): string | null =>
  p.channelId ? `/chat/${p.channelId}${p.conversationId ? `?c=${encodeURIComponent(p.conversationId)}` : ''}` : null;

const excerpt = (body: string) => {
  const line = body.replace(/\s+/g, ' ').trim();
  return line.length > 140 ? `${line.slice(0, 139)}…` : line;
};

const inMyTab = (p: AskProgress, m: Pick<Message, 'channelId' | 'conversationId'>) => !!p.channelId && m.channelId === p.channelId && (m.conversationId ?? null) === (p.conversationId ?? null);

/** Progress of one request after a chat event (created / updated message of its tab). */
export function askOnMessage(p: AskProgress, m: Pick<Message, 'id' | 'channelId' | 'conversationId' | 'author' | 'body' | 'metadata'>): AskProgress {
  if (p.status === 'done' || p.status === 'failed' || !inMyTab(p, m) || m.author.kind === 'user') return p;
  const meta = m.metadata ?? {};
  if (m.author.kind === 'system' || meta['kind'] === 'agent_unavailable') {
    // a refusal (agent off, not allowed, no Claude account…) is posted as a message in the tab
    return meta['kind'] === 'agent_unavailable' || meta['agentId'] === p.agentId ? { ...p, status: 'failed', note: excerpt(m.body) || dashboardMessages.t('ask.couldNotStart') } : p;
  }
  if (m.author.id !== p.agentId) return p;
  if (p.replyId && m.id !== p.replyId) return p;
  if (!p.replyId && p.messageId && meta['inReplyTo'] && meta['inReplyTo'] !== p.messageId) return p;
  if (meta['streaming'] === true) return { ...p, status: 'working', replyId: m.id };
  if (meta['payerBlocked']) return { ...p, status: 'failed', replyId: m.id, note: dashboardMessages.t('ask.payerBlocked') };
  const failed = meta['status'] === 'failed';
  return { ...p, status: failed ? 'failed' : 'done', replyId: m.id, activity: null, note: excerpt(m.body) || (failed ? dashboardMessages.t('ask.endedWithError') : '') };
}
