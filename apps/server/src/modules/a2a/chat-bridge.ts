import type { Id, Message, RemoteAgentTask } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { RemoteAgents } from './remote.ts';
import * as repo from './repo.ts';
import { a2aOn } from './server.ts';

/** `@[Name](user|agent:<uuid>)` markup written by the chat composer. */
const MARKUP_RE = /@\[([^\]\n]{1,120})\]\((?:user|agent):[0-9a-f-]{36}\)/gi;
/** plain `@slug` not preceded by a word char, `@`, `[` or `]`, not part of an e-mail address */
const HANDLE_RE = /(^|[^\w@[\]])@([a-z0-9][a-z0-9-]{0,62})(?![\w-]*\]\()/gi;

/** Plain `@slug` handles (lower-cased, unique, in order), ignoring code spans and markup. */
export function findHandles(body: string): string[] {
  const clean = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(MARKUP_RE, ' ');
  const out: string[] = [];
  for (const m of clean.matchAll(HANDLE_RE)) {
    const h = m[2]!.toLowerCase().replace(/-+$/, '');
    if (h && !out.includes(h)) out.push(h);
  }
  return out;
}

/** Text sent to the remote agent: markup → `@Name`, the agent's own handle removed. */
export function promptFromMessage(body: string, slug: string): string {
  const handle = new RegExp(`(^|[^\\w@[\\]])@${slug.replace(/[-]/g, '\\-')}(?![\\w-])[,:]?\\s*`, 'gi');
  return body
    .replace(MARKUP_RE, (_all, name: string) => `@${name}`)
    .replace(handle, '$1')
    .trim();
}

export function replyBody(name: string, task: RemoteAgentTask): string {
  const header = `**${name}** · remote A2A agent`;
  switch (task.state) {
    case 'completed':
      return `${header}\n\n${task.output?.trim() || '_(empty reply)_'}`;
    case 'input-required':
      return `${header} · waiting for an answer\n\n${task.output?.trim() || 'The agent asks for more information; answer in this thread and mention it again.'}`;
    case 'auth-required':
      return `${header} · needs authentication\n\n${task.output?.trim() || 'The remote agent needs more authentication.'}`;
    case 'canceled':
      return `${header} · cancelled`;
    case 'rejected':
      return `${header} · rejected the task\n\n${task.error ?? task.output ?? ''}`.trim();
    default:
      return `${header} · error\n\n${task.error ?? 'The remote agent did not answer.'}`;
  }
}

/**
 * Chat ↔ remote agents: a user message with `@<slug>` of an enabled remote agent of the org is
 * sent to that agent (as the author) and the answer is posted in the message's thread. Follow-ups
 * in the same thread continue the remote A2A context (and answer `input-required` tasks).
 * Handles that are also Hive5 agent slugs are left to the chat module.
 */
export function registerChatBridge(ctx: ModuleContext, remote: RemoteAgents): { idle(): Promise<void> } {
  const inflight = new Set<Promise<void>>();

  const handle = async (message: Message, agent: repo.StoredRemoteAgent) => {
    const chat = ctx.services.chat;
    const userId = message.author.id as Id;
    const threadId = message.threadId ?? message.id;
    const previous = await repo.lastThreadTask(ctx.db, agent.id, threadId);
    const text = promptFromMessage(message.body, agent.slug);
    if (!text) return;
    let task: RemoteAgentTask;
    try {
      task = await remote.send({
        remoteAgentId: agent.id,
        actingUserId: userId,
        text,
        contextId: previous?.contextId ?? null,
        taskId: previous && (previous.state === 'input-required' || previous.state === 'auth-required') ? previous.taskId : null,
        context: { source: 'chat', channelId: message.channelId, threadId, messageId: message.id },
      });
    } catch (err) {
      await chat.postMessage({
        channelId: message.channelId,
        threadId,
        orgId: agent.orgId,
        onBehalfOf: userId,
        author: { kind: 'system' },
        body: `**${agent.name}** · remote A2A agent · error\n\n${(err as Error).message}`,
        metadata: { a2a: { remoteAgentId: agent.id, remoteAgentSlug: agent.slug, state: 'failed' } },
      });
      return;
    }
    await chat.postMessage({
      channelId: message.channelId,
      threadId,
      orgId: agent.orgId,
      onBehalfOf: userId,
      author: { kind: 'system' },
      body: replyBody(agent.name, task),
      metadata: { a2a: { remoteAgentId: agent.id, remoteAgentSlug: agent.slug, remoteTaskId: task.id, state: task.state } },
    });
  };

  ctx.bus.on('chat.message.created', async ({ message }) => {
    if (message.author.kind !== 'user' || message.deletedAt) return;
    if (message.metadata && typeof message.metadata === 'object' && 'a2a' in message.metadata) return;
    const handles = findHandles(message.body);
    if (!handles.length) return;
    const chat = ctx.services.optional('chat');
    if (!chat) return;
    const channel = await chat.getChannel(message.channelId);
    if (!channel || channel.archivedAt) return;
    // PLQ-640 (D86): `@slug` of a remote agent does nothing while a2a is off in the org
    if (!(await a2aOn(ctx, channel.orgId))) return;
    const agents = ctx.services.optional('agents');
    for (const slug of handles.slice(0, 5)) {
      const agent = await repo.getRemoteAgentBySlug(ctx.db, channel.orgId, slug);
      if (!agent || !agent.enabled) continue;
      if (agents && (await agents.getAgentBySlug(channel.orgId, slug).catch(() => null))) continue;
      if (!(await chat.canWrite(message.author.id as Id, message.channelId).catch(() => false))) continue;
      const p = handle(message, agent)
        .catch((err) => ctx.log.error({ err, remoteAgentId: agent.id, messageId: message.id }, 'a2a chat bridge failed'))
        .finally(() => inflight.delete(p));
      inflight.add(p);
    }
  });

  return {
    async idle() {
      while (inflight.size) await Promise.allSettled([...inflight]);
    },
  };
}
