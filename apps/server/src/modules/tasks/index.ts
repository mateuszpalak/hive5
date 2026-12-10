import { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import type { ModuleManifestInput } from '../../sdk.ts';
import { tasksDashboard } from './dashboard.ts';
import { createLinearBridge } from './linear-bridge.ts';
import { registerRoutes } from './routes/index.ts';
import { createTasksService } from './service.ts';
import { tasksSettings, type TasksContext } from './settings.ts';

export const manifest = { id: 'tasks', optional: false, requires: [], settings: tasksSettings } satisfies ModuleManifestInput;

export const LINEAR_WEBHOOK_PATH = '/api/plugins/linear/webhook';

export async function register(ctx: TasksContext): Promise<void> {
  const service = createTasksService(ctx);
  for (const name of ['tasks', 'chatTasks', 'agentTasks'] as const) ctx.services.provide(name, service);

  const linear = createLinearBridge(ctx, service);
  registerRoutes(ctx, service, linear);

  if (!ctx.rootApp.hasRoute({ method: 'POST', url: LINEAR_WEBHOOK_PATH })) {
    ctx.rootApp.post(
      LINEAR_WEBHOOK_PATH,
      {
        bodyLimit: 2 * 1024 * 1024,
        preParsing: async (req: FastifyRequest, _reply, payload) => {
          const chunks: Buffer[] = [];
          for await (const chunk of payload) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
          const raw = Buffer.concat(chunks);
          (req as FastifyRequest & { rawBody?: string }).rawBody = raw.toString('utf8');
          return Readable.from([raw]);
        },
      },
      async (req, reply) => {
        const res = await linear.handleWebhook({
          headers: req.headers,
          rawBody: (req as FastifyRequest & { rawBody?: string }).rawBody ?? '',
          body: req.body,
          query: Object.fromEntries(Object.entries((req.query ?? {}) as Record<string, unknown>).filter(([, v]) => typeof v === 'string')) as Record<string, string>,
        });
        return reply.status(res.status).send(res.body);
      },
    );
  }

  ctx.bus.on('agent.run.finished', async ({ runId, status, result, error }) => {
    await service.finishAgentRun(runId, { status, result, error });
  });
  ctx.bus.on('project.created', async ({ project, createdBy }) => {
    await service.seedProject(project.id, createdBy ?? null);
  });
  ctx.bus.on('workflow.run.updated', async ({ run }) => {
    await service.onWorkflowRunUpdated(run);
  });
  ctx.bus.on('integration.event', async (ev) => {
    await linear.handleIntegrationEvent(ev);
  });

  ctx.onProjectDelete(async (tx, project) => {
    await tx`DELETE FROM tasks WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_columns WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_boards WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_counters WHERE project_id = ${project.id}`;
  });

  ctx.onReady(() => {
    ctx.services.optional('dashboard')?.register(tasksDashboard(ctx.db));
    if (ctx.settings.linearScheduler) linear.start();
  });
  ctx.onClose(async () => {
    linear.stop();
    await service.idle();
  });
}
