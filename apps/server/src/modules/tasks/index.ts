import { Readable } from 'node:stream';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { tasksDashboard } from './dashboard.ts';
import { createLinearBridge } from './linear-bridge.ts';
import { registerRoutes } from './routes.ts';
import { createTasksService } from './service.ts';

/** D86: core module, always on (D76: onboarding ends with a project; optional later) */
export const manifest = { id: 'tasks', optional: false, requires: [] } satisfies ModuleManifestInput;

export const LINEAR_WEBHOOK_PATH = '/api/plugins/linear/webhook';

/** Tasks & kanban (PLAN §7): board, columns, comments, activity, agents/workflows, Linear sync. */
export async function register(ctx: ModuleContext): Promise<void> {
  const service = createTasksService(ctx);
  ctx.services.provide('tasks', service);

  const linear = createLinearBridge(ctx, service);
  registerRoutes(ctx, service, linear);

  // Linear webhook: no session auth; the signature (webhook secret) is verified by the plugin.
  // The raw body is captured in preParsing because the HMAC covers the exact bytes.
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

  // Agent runs started from tasks: record completion even when the in-process handle is gone.
  ctx.bus.on('agent.run.finished', async ({ runId, status, result, error }) => {
    await service.finishAgentRun(runId, { status, result, error });
  });
  // PLQ-485 (D42): a new project's default board and columns follow its creator's language
  ctx.bus.on('project.created', async ({ project, createdBy }) => {
    await service.seedProject(project.id, createdBy ?? null);
  });
  ctx.bus.on('workflow.run.updated', async ({ run }) => {
    await service.onWorkflowRunUpdated(run);
  });
  // Linear webhooks delivered to the marketplace alias (/webhooks/linear/<orgId>).
  ctx.bus.on('integration.event', async (ev) => {
    await linear.handleIntegrationEvent(ev);
  });

  // PLQ-631 (D89): deleting an archived project removes its tasks (comments and history go with
  // them), boards, columns and the task counter
  ctx.onProjectDelete(async (tx, project) => {
    await tx`DELETE FROM tasks WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_columns WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_boards WHERE project_id = ${project.id}`;
    await tx`DELETE FROM task_counters WHERE project_id = ${project.id}`;
  });

  ctx.onReady(() => {
    ctx.services.optional('dashboard')?.register(tasksDashboard(ctx.db));
    if (ctx.config.modules.tasksLinearScheduler) linear.start();
  });
  ctx.onClose(async () => {
    linear.stop();
    await service.idle();
  });
}
