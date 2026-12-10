import { type Id, type RemoteAgentTask } from '@hive/contracts';
import { forbidden, notFound, sm } from '../../../sdk.ts';
import { createRemoteClient } from '../client.ts';
import { isTerminal } from '../mapping.ts';
import * as repo from '../repo.ts';
import type { RemoteDeps } from './deps.ts';

export function createRemoteTaskControl(deps: Pick<RemoteDeps, 'ctx' | 'running' | 'emitTask' | 'fetchFor'>) {
  const { ctx, running, emitTask, fetchFor } = deps;

  return {
    async cancel(taskId: Id, actingUserId: Id): Promise<RemoteAgentTask> {
      const task = await repo.getRemoteTask(ctx.db, taskId);
      if (!task) throw notFound(sm('remoteAgentTaskNotFound'));
      if (task.actingUserId !== actingUserId) {
        const role = await ctx.auth.getOrgRole(actingUserId, task.orgId);
        if (role !== 'admin' && role !== 'owner') throw forbidden(sm('cancelOnlyOwnTasks'));
      }
      const ctl = running.get(taskId);
      if (ctl) {
        ctl.abort(new Error('Cancelled'));
        for (let i = 0; i < 100 && running.has(taskId); i++) await new Promise((r) => setTimeout(r, 20));
        return (await repo.getRemoteTask(ctx.db, taskId)) ?? task;
      }
      if (isTerminal(task.state)) return task;
      const agent = await repo.getRemoteAgent(ctx.db, task.remoteAgentId);
      if (agent?.cardRaw && task.taskId) {
        try {
          const client = await createRemoteClient(agent.cardRaw, fetchFor(agent.storedAuth, agent.cardUrl));
          await client.cancelTask({ tenant: '', id: task.taskId, metadata: undefined }, { signal: AbortSignal.timeout(10_000) });
        } catch (err) {
          ctx.log.info({ err, taskId }, 'a2a remote cancel failed');
        }
      }
      const updated = await repo.updateRemoteTask(ctx.db, taskId, { state: 'canceled', error: 'Anulowano' });
      await emitTask(updated);
      return updated;
    },

    listTasks: (remoteAgentId: Id, actingUserId?: Id, limit?: number) => repo.listRemoteTasks(ctx.db, { remoteAgentId, ...(actingUserId ? { actingUserId } : {}), ...(limit ? { limit } : {}) }),

    abortAll(reason: string) {
      for (const ctl of running.values()) ctl.abort(new Error(reason));
    },

    runningCount: () => running.size,
  };
}
