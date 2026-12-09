import type { HandoffResponse, HandoffsResponse, TeamLimitsResponse, TeamSettingsResponse } from '@hive/contracts';
import { z } from 'zod';
import type { HandoffStatus } from '@hive/contracts';
import type { ModuleContext, ServerMessage, ModuleManifestInput } from '../../sdk.ts';
import { renderServerMessage, sm } from '../../sdk.ts';
import { createTeamService } from './service.ts';

/** D86: optional, an org admin or owner may switch it off (data kept, migrations still run) */
export const manifest = { id: 'team', optional: true, requires: [] } satisfies ModuleManifestInput;

const SWEEP_MS = 60_000;

/**
 * Team (PLAN §5a): who may see whose Claude limits, "Team limits", and handing work off
 * ("Hand off…") to a teammate with free limits; the run then executes on the executor's
 * account / device (`agent_runs.executor_user_id`), results go back to the requester.
 *
 *   GET  /api/team/settings              my sharing / auto-accept settings
 *   PUT  /api/team/settings
 *   GET  /api/team/limits                limits of the people who share them with me (+ suggestion)
 *   GET  /api/team/handoffs?box=incoming|outgoing|all&status=pending,running
 *   GET  /api/team/handoffs/:id
 *   POST /api/team/handoffs              request { executorId, agentId?, prompt?, source, estimate, maxTurns?, maxMinutes? }
 *   POST /api/team/handoffs/:id/decide   executor: { decision: accept|reject, runnerTarget?, maxTurns?, comment? }
 *   POST /api/team/handoffs/:id/cancel   requester (pending) / either side (running → stops the run)
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const service = createTeamService(ctx);
  ctx.services.provide('team', service);
  const member = { preHandler: ctx.auth.requireOrgRole('member') };
  const idParams = z.object({ id: z.string().uuid() });

  ctx.app.get('/settings', member, async (req) => ({ settings: await service.settings(ctx.auth.org(req).id, ctx.auth.user(req).id) }) satisfies TeamSettingsResponse);
  ctx.app.put('/settings', member, async (req) => ({ settings: await service.saveSettings(ctx.auth.org(req).id, ctx.auth.user(req).id, req.body) }) satisfies TeamSettingsResponse);
  ctx.app.get('/limits', member, async (req) => (await service.limits(ctx.auth.org(req).id, ctx.auth.user(req).id)) satisfies TeamLimitsResponse);

  ctx.app.get('/handoffs', member, async (req) => {
    const q = z
      .object({
        box: z.enum(['incoming', 'outgoing', 'all']).default('all'),
        status: z
          .string()
          .optional()
          .transform((v) => (v ? (v.split(',').filter(Boolean) as HandoffStatus[]) : undefined)),
      })
      .parse(req.query);
    return { handoffs: await service.list(ctx.auth.org(req).id, ctx.auth.user(req).id, q.box, q.status) } satisfies HandoffsResponse;
  });
  ctx.app.get('/handoffs/:id', member, async (req) => ({ handoff: await service.get(idParams.parse(req.params).id, ctx.auth.user(req).id) }) satisfies HandoffResponse);
  ctx.app.post('/handoffs', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const handoff = await service.create(ctx.auth.org(req).id, ctx.auth.user(req).id, req.body);
    return reply.status(201).send({ handoff } satisfies HandoffResponse);
  });
  ctx.app.post('/handoffs/:id/decide', member, async (req) => ({ handoff: await service.decide(idParams.parse(req.params).id, ctx.auth.user(req).id, req.body) }) satisfies HandoffResponse);
  ctx.app.post('/handoffs/:id/cancel', member, async (req) => ({ handoff: await service.cancel(idParams.parse(req.params).id, ctx.auth.user(req).id) }) satisfies HandoffResponse);

  ctx.bus.on('agent.run.finished', (e) => {
    void service.onRunFinished(e).catch((err: unknown) => ctx.log.warn({ err, runId: e.runId }, 'handoff run bookkeeping failed'));
  });

  let timer: NodeJS.Timeout | null = null;
  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register({
      id: 'team',
      async collect(q) {
        const pending = await service.pendingFor(q.orgId, q.userId);
        // PLQ-490 (D42): in the viewer's language
        const t = (m: ServerMessage) => renderServerMessage(q.locale ?? 'en', m);
        return {
          decisions: pending.map((h) => ({
            key: `handoff:${h.id}`,
            kind: 'handoff' as const,
            title: t(sm('card.handoffRequest', { title: h.source.title })),
            detail: [h.agentName ? t(sm('card.handoffAgent', { name: h.agentName })) : null, h.estimate || null].filter(Boolean).join(' · ') || undefined,
            link: `/team?handoff=${h.id}`,
            createdAt: h.createdAt,
            ref: { handoffId: h.id },
            from: h.requesterName,
          })),
        };
      },
    });
    if (ctx.config.modules.teamBackground) {
      timer = setInterval(() => void service.sweep().catch((err: unknown) => ctx.log.warn({ err }, 'team sweep failed')), SWEEP_MS);
      timer.unref();
    }
  });
  ctx.onClose(async () => {
    if (timer) clearInterval(timer);
  });
}
