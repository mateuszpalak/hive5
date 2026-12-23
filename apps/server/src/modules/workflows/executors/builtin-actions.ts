import { isJsonObject, type JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { toStr } from '../expression.ts';
import { callerContext, ENGINE_CONTEXT_KEYS } from '../run-context.ts';
import * as store from '../store.ts';
import type { ActionCheckResult, RunRow, StepOutcome } from '../types.ts';
import { asActor, createTaskOnce } from './actors.ts';
import type { ExecContext } from './context.ts';
import { s } from './util.ts';

export interface BuiltinAction {
  description: string;
  params: string[];
  run(ec: ExecContext, p: JsonObject): Promise<StepOutcome>;
  check?(ctx: ModuleContext, run: RunRow, p: JsonObject, key: string): Promise<ActionCheckResult>;
}

const SAFE_TO_REPEAT = async (): Promise<ActionCheckResult> => ({ status: 'not_found' });

export const BUILTIN_ACTIONS: Record<string, BuiltinAction> = {
  'hive.post_message': {
    description: 'Send a message to a chat channel',
    params: ['channelId', 'body'],
    async run(ec, p) {
      const chat = ec.ctx.services.optional('chat');
      if (!chat) return { status: 'failed', error: 'The chat module is unavailable' };
      if (!s(p['channelId']) || !s(p['body'])) return { status: 'failed', error: 'Required parameters: channelId, body' };
      if (!ec.run.actingUserId && (await chat.getChannel(s(p['channelId'])))?.kind !== 'public') {
        return { status: 'failed', error: 'A run without a person to act for can post only to public channels' };
      }
      const msg = await chat.postMessage({
        channelId: s(p['channelId']),
        author: { kind: 'system' },
        body: s(p['body']),
        orgId: ec.run.orgId,
        ...(ec.run.actingUserId ? { onBehalfOf: ec.run.actingUserId } : {}),
        metadata: { workflowRunId: ec.run.id, workflowNodeId: ec.node.id, idempotencyKey: ec.idempotencyKey },
      });
      return { status: 'succeeded', output: { messageId: msg.id, channelId: msg.channelId } };
    },
  },
  'hive.create_task': {
    description: 'Create a task in the project',
    params: ['title', 'description', 'projectId', 'assignee', 'priority', 'dedupeKey'],
    async run(ec, p) {
      const tasks = ec.ctx.services.optional('tasks');
      if (!tasks) return { status: 'failed', error: 'The tasks module is unavailable' };
      const projectId = s(p['projectId']) || ec.run.projectId;
      if (!projectId) return { status: 'failed', error: 'No project for the new task' };
      if (!s(p['title'])) return { status: 'failed', error: 'Required parameter: title' };
      const { task, reused } = await createTaskOnce(
        tasks,
        {
          orgId: ec.run.orgId,
          projectId,
          title: s(p['title']),
          description: s(p['description']),
          assignee: asActor(p['assignee'], ec.run),
          ...(['none', 'low', 'medium', 'high', 'urgent'].includes(s(p['priority'])) ? { priority: s(p['priority']) as 'low' } : {}),
          links: [{ kind: 'workflow_run', runId: ec.run.id }],
        },
        s(p['dedupeKey']) || `workflow:${ec.idempotencyKey}`,
        { kind: 'system' },
      );
      if (reused) ec.log(`Used the existing task #${task.number}`);
      return { status: 'succeeded', output: { taskId: task.id, taskNumber: task.number, reused } };
    },
    async check(ctx, run, p, key) {
      const tasks = ctx.services.optional('tasks');
      if (!tasks) return { status: 'unknown', reason: 'The tasks module cannot check whether the task was created' };
      const task = await tasks.findTaskByDedupeKey(run.orgId, s(p['dedupeKey']) || `workflow:${key}`);
      return task ? { status: 'found', output: { taskId: task.id, taskNumber: task.number, reused: true } } : { status: 'not_found' };
    },
  },
  'hive.update_task': {
    description: 'Change the task linked to the run (status, priority, labels)',
    params: ['taskId', 'status', 'priority', 'labels', 'title', 'description'],
    async run(ec, p) {
      const tasks = ec.ctx.services.optional('tasks');
      if (!tasks) return { status: 'failed', error: 'The tasks module is unavailable' };
      const taskId = s(p['taskId']) || ec.run.taskId;
      if (!taskId) return { status: 'failed', error: 'The run is not linked to a task' };
      if ((await tasks.getTask(taskId))?.orgId !== ec.run.orgId) return { status: 'failed', error: 'Task not found' };
      const patch: Record<string, unknown> = {};
      for (const k of ['status', 'priority', 'title', 'description'] as const) if (s(p[k])) patch[k] = s(p[k]);
      if (Array.isArray(p['labels'])) patch['labels'] = p['labels'].map(toStr);
      const task = await tasks.updateTask(taskId, patch, { kind: 'system' });
      return { status: 'succeeded', output: { taskId: task.id, status: task.status } };
    },
    check: SAFE_TO_REPEAT,
  },
  'hive.set': {
    description: 'Set run context variables',
    params: ['values'],
    async run(ec, p) {
      const values = p['values'];
      if (!isJsonObject(values)) return { status: 'failed', error: 'The values parameter must be an object' };
      const reserved = Object.keys(values).filter((key) => ENGINE_CONTEXT_KEYS.has(key));
      if (reserved.length) ec.log(`Ignored the variables only the engine sets: ${reserved.join(', ')}`);
      const patch = callerContext(values);
      return { status: 'succeeded', output: { values: patch }, contextPatch: patch };
    },
    check: SAFE_TO_REPEAT,
  },
  'hive.save_artifact': {
    description: 'Save an artifact (a knowledge document) linked to the run',
    params: ['name', 'title', 'body'],
    async run(ec, p) {
      const name = s(p['name']);
      if (!name || !s(p['body'])) return { status: 'failed', error: 'Required parameters: name, body' };
      const art = await ec.saveArtifact({ name, title: s(p['title']) || name, body: toStr(p['body']) });
      return { status: 'succeeded', output: { artifactId: art.id, docId: art.docId, name } };
    },
    async check(ctx, run, p, key) {
      const art = await store.findArtifactByStepKey(ctx.db, run.id, key, s(p['name']));
      return art ? { status: 'found', output: { artifactId: art.id, docId: art.docId, name: art.name } } : { status: 'not_found' };
    },
  },
  'hive.notify': {
    description: 'Send a notification to users',
    params: ['userIds', 'title', 'body'],
    async run(ec, p) {
      const named = p['userIds'] === 'starter' ? [asActor('starter', ec.run)?.id] : Array.isArray(p['userIds']) ? p['userIds'] : [p['userIds']];
      const wanted = [...new Set(named.map(toStr).filter(Boolean))];
      if (wanted.length === 0) return { status: 'failed', error: 'No notification recipients' };
      const members = new Set(await ec.ctx.identity.orgMemberIds(ec.run.orgId));
      const ids = wanted.filter((id) => members.has(id));
      if (ids.length < wanted.length) ec.log(`Not notified, not in this organization: ${wanted.length - ids.length}`);
      if (ids.length === 0) return { status: 'succeeded', output: { notified: [] } };
      await ec.ctx.bus.emit(
        'notification',
        {
          notification: {
            id: crypto.randomUUID(),
            kind: 'workflow',
            title: s(p['title']) || ec.workflowName,
            body: s(p['body']),
            link: `/workflows/runs/${ec.run.id}`,
            createdAt: new Date().toISOString(),
          },
        },
        { audience: { users: ids } },
      );
      return { status: 'succeeded', output: { notified: ids } };
    },
    check: SAFE_TO_REPEAT,
  },
};
