import { z } from 'zod';
import type { DevicePreview, DevicePreviewsResponse, Id, PreviewVisitResponse, RunPreview, RunPreviewResponse, RunPreviewsResponse } from '@hive/contracts';
import { badRequest, conflict, forbidden, notFound, requirePersonInApp, routeParams, sm } from '../../../sdk.ts';
import { previewStanding } from '../preview/access.ts';
import type { OpeningFailure, OpenPreview } from '../preview/previews.ts';
import type { PreviewSetup } from '../preview/start.ts';
import type { RunnersRuntime } from '../runtime.ts';

const runParams = z.object({ runId: z.string().uuid() });
const taskParams = z.object({ taskId: z.string().uuid() });

const OPENING_FAILED: Record<OpeningFailure, ReturnType<typeof sm>> = {
  too_many: sm('previewTooMany'),
  no_answer: sm('previewNoAnswer'),
  unavailable: sm('previewUnavailable'),
};

const times = (p: OpenPreview) => ({
  openedAt: new Date(p.openedAt).toISOString(),
  closesAt: new Date(p.closesAt).toISOString(),
  people: new Set([...p.grants.values()].map((g) => g.userId)).size,
});

export function registerPreviewRoutes(rt: RunnersRuntime, { previews, missing }: PreviewSetup): void {
  const { ctx, member, environments } = rt;
  const limited = (max: number) => ({ ...member, config: { rateLimit: { max, timeWindow: '1 minute' } } });

  async function previewFor(userId: Id, runId: Id): Promise<RunPreview | null> {
    const { environment, ownerId, refusal } = await previewStanding(rt, runId);
    if (!environment) return null;
    const open = previews.ofRun(runId);
    return { runId, onMyDevice: ownerId === userId, refusal: missing ?? refusal, open: open && times(open) };
  }

  async function assertReads(userId: Id, runId: Id): Promise<void> {
    if (!(await ctx.services.agents.canReadRun(userId, runId))) throw notFound();
  }

  ctx.app.get('/runs/:runId/preview', member, async (req): Promise<RunPreviewResponse> => {
    const { runId } = routeParams(req, runParams);
    const user = ctx.auth.user(req);
    await assertReads(user.id, runId);
    return { preview: await previewFor(user.id, runId) };
  });

  ctx.app.post('/runs/:runId/preview', limited(30), async (req): Promise<RunPreviewResponse> => {
    const { runId } = routeParams(req, runParams);
    const org = ctx.auth.org(req);
    const user = requirePersonInApp(ctx.auth.user(req), sm('previewPersonOnly'));
    await assertReads(user.id, runId);
    const { environment, ownerId, refusal } = await previewStanding(rt, runId);
    if (ownerId !== null && ownerId !== user.id) throw forbidden(sm('previewOwnerOnly'));
    const refused = missing ?? refusal;
    if (refused || !environment) throw badRequest(sm('previewUnavailable'), { reason: refused ?? 'no_application' });
    const opened = await previews.open({ runId, orgId: org.id, deviceId: environment.deviceId, ownerId: user.id });
    if (typeof opened === 'string') throw conflict(OPENING_FAILED[opened]);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.preview.opened', target: runId, data: { deviceId: environment.deviceId, port: opened.appPort } });
    return { preview: await previewFor(user.id, runId) };
  });

  ctx.app.delete('/runs/:runId/preview', member, async (req): Promise<RunPreviewResponse> => {
    const { runId } = routeParams(req, runParams);
    const user = ctx.auth.user(req);
    const open = previews.ofRun(runId);
    if (open && open.ownerId === user.id) previews.closeByOwner(runId);
    else {
      await assertReads(user.id, runId);
      if (open) throw forbidden(sm('previewOwnerOnly'));
    }
    return { preview: await previewFor(user.id, runId) };
  });

  ctx.app.post('/runs/:runId/preview/visit', limited(30), async (req): Promise<PreviewVisitResponse> => {
    const { runId } = routeParams(req, runParams);
    const user = requirePersonInApp(ctx.auth.user(req), sm('previewPersonOnly'));
    await assertReads(user.id, runId);
    const open = previews.ofRun(runId);
    const url = open && previews.ticketUrl(open, user);
    if (!url) throw conflict(sm('previewNotOpen'));
    return { url };
  });

  ctx.app.get('/previews', member, async (req): Promise<DevicePreviewsResponse> => {
    const mine = previews.list().filter((p) => p.ownerId === ctx.auth.user(req).id && p.orgId === ctx.auth.org(req).id);
    const shown = mine.map(async (p): Promise<DevicePreview> => ({ runId: p.runId, deviceId: p.deviceId, deviceName: (await rt.repo.get(p.deviceId))?.name ?? '', ...times(p) }));
    return { previews: await Promise.all(shown) };
  });

  ctx.app.get('/tasks/:taskId/previews', member, async (req): Promise<RunPreviewsResponse> => {
    const { taskId } = routeParams(req, taskParams);
    const user = ctx.auth.user(req);
    const candidates = await environments.runsWithApplication(ctx.auth.org(req).id);
    const shown = candidates.map(async (runId) => {
      if ((await ctx.services.agents.getRun(runId))?.context.taskId !== taskId) return null;
      if (!(await ctx.services.agents.canReadRun(user.id, runId))) return null;
      const preview = await previewFor(user.id, runId);
      return preview && (preview.open || (preview.onMyDevice && preview.refusal === null)) ? preview : null;
    });
    return { previews: (await Promise.all(shown)).filter((p) => p !== null) };
  });
}
