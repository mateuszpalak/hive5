import { isUuid, type Actor, type Id, type Task, type TaskLinkInfo } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';

const MAX_MESSAGE_CHARS = 200;
const MAX_LINKS = 50;

type Entry = [Id, TaskLinkInfo];

async function authorName(ctx: ModuleContext, author: Actor): Promise<string | null> {
  if (!author.id) return null;
  if (author.kind === 'user') return (await ctx.identity.getUser(author.id))?.name ?? null;
  if (author.kind === 'agent') return (await ctx.services.optional('agents')?.getAgent(author.id))?.name ?? null;
  return null;
}

async function messageInfo(ctx: ModuleContext, messageId: Id, orgId: Id, viewerId: Id): Promise<Entry[]> {
  const chat = ctx.services.optional('chat');
  const message = await chat?.getMessage(messageId);
  if (!chat || !message || message.deletedAt || !(await chat.canRead(viewerId, message.channelId))) return [];
  if ((await chat.getChannel(message.channelId))?.orgId !== orgId) return [];
  const title = message.body.replace(/\s+/g, ' ').trim().slice(0, MAX_MESSAGE_CHARS);
  return title ? [[messageId, { title, author: await authorName(ctx, message.author) }]] : [];
}

async function documentInfo(ctx: ModuleContext, docId: Id, orgId: Id, viewerId: Id): Promise<Entry[]> {
  const doc = await ctx.services.optional('knowledge')?.readDoc({ docId, viewer: { kind: 'user', id: viewerId } });
  return doc?.scope.orgId === orgId ? [[docId, { title: doc.title }]] : [];
}

async function workflowRunInfo(ctx: ModuleContext, runIds: Id[], orgId: Id): Promise<Entry[]> {
  const runs = runIds.length ? await ctx.services.optional('taskWorkflows')?.runLabels({ orgId, runIds }) : [];
  return (runs ?? []).map((r) => [r.id, { title: r.workflowName, runStatus: r.status, onHold: r.onHold }]);
}

export async function taskLinkInfo(ctx: ModuleContext, task: Task, viewerId: Id): Promise<Record<Id, TaskLinkInfo>> {
  const links = task.links.slice(0, MAX_LINKS);
  const runIds = links.flatMap((l) => (l.kind === 'workflow_run' && isUuid(l.runId) ? [l.runId] : []));
  const lookups = links.flatMap((l) => {
    if (l.kind === 'message' && isUuid(l.messageId)) return [messageInfo(ctx, l.messageId, task.orgId, viewerId)];
    if (l.kind === 'knowledge' && isUuid(l.docId)) return [documentInfo(ctx, l.docId, task.orgId, viewerId)];
    return [];
  });
  const found = await Promise.allSettled([workflowRunInfo(ctx, runIds, task.orgId), ...lookups]);
  return Object.fromEntries(
    found.flatMap((r) => {
      if (r.status === 'fulfilled') return r.value;
      ctx.log.warn({ err: r.reason as unknown, taskId: task.id }, 'reading the title of a task link failed');
      return [];
    }),
  );
}
