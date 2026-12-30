import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { tasksDashboard } from './dashboard.ts';
import { registerRoutes } from './routes/index.ts';
import { createTasksService } from './service.ts';

export const manifest = { id: 'tasks', optional: false, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  const service = createTasksService(ctx);
  for (const name of ['tasks', 'chatTasks', 'agentTasks'] as const) ctx.services.provide(name, service);
  ctx.services.provide('taskSync', {
    findBySource: service.findBySource,
    listBySource: service.listBySource,
    setHidden: service.setHidden,
    isTombstoned: service.isTombstoned,
    createTask: service.createTask,
    updateTask: service.updateTask,
    recordActivity: (task, actor, kind, data) => service.recordActivity(task, actor, kind, data),
  });

  registerRoutes(ctx, service);

  ctx.bus.on('agent.run.finished', async ({ runId, status, result, error }) => {
    await service.finishAgentRun(runId, { status, result, error });
  });
  ctx.bus.on('project.created', async ({ project, createdBy }) => {
    await service.seedProject(project.id, createdBy ?? null);
  });
  ctx.bus.on('workflow.run.updated', async ({ run }) => {
    await service.onWorkflowRunUpdated(run);
  });

  ctx.onProjectDelete(async (tx, project) => {
    await tx`DELETE FROM tasks WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_columns WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_boards WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_counters WHERE project_id = ${project.id}`;
  });

  ctx.onReady(() => {
    ctx.services.optional('dashboard')?.register(tasksDashboard(ctx.db));
  });
  ctx.onClose(async () => {
    await service.idle();
  });
}
