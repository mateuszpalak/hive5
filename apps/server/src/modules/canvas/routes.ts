import { z } from 'zod';
import { CANVAS_CONFLICT_CODE, canvasPublishBodySchema, canvasRestoreBodySchema, canvasSetBodySchema, type CanvasWriteResult } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { HttpError, sm, parseRequest } from '../../sdk.ts';
import type { CanvasServiceImpl } from './service.ts';

export function registerRoutes(ctx: ModuleContext, canvas: CanvasServiceImpl): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const params = z.object({ channelId: z.string().uuid() });

  const context = async (req: Parameters<typeof auth.user>[0]) => {
    const user = auth.user(req);
    const org = auth.org(req);
    if (!(await canvas.orgEnabled(org.id))) throw new HttpError(404, 'module_off', sm('moduleOff', { module: 'canvas' }), { module: 'canvas' });
    return { user, org };
  };

  const written = (res: CanvasWriteResult) => {
    if (!res.ok) {
      throw new HttpError(409, CANVAS_CONFLICT_CODE, sm('documentChangedMeantimeCurrentVersion', { revision: res.conflict.current.revision }), res.conflict);
    }
    return { canvas: res.canvas };
  };

  app.get('/channels/:channelId', member, async (req) => {
    const { channelId } = parseRequest(params, req.params);
    const { user, org } = await context(req);
    await canvas.assertRead(user.id, channelId, org.id);
    return { canvas: await canvas.get(channelId), canWrite: await canvas.canWrite(user.id, channelId) };
  });

  app.put('/channels/:channelId', member, async (req) => {
    const { channelId } = parseRequest(params, req.params);
    const body = parseRequest(canvasSetBodySchema, req.body);
    const { user, org } = await context(req);
    await canvas.assertWrite(user.id, channelId, org.id);
    return written(
      await canvas.set(channelId, { body: body.body, expectedRevision: body.expectedRevision, ...(body.title !== undefined ? { title: body.title } : {}) }, { kind: 'user', id: user.id }),
    );
  });

  app.post('/channels/:channelId/append', member, async (req) => {
    const { channelId } = parseRequest(params, req.params);
    const body = parseRequest(z.object({ text: z.string().min(1).max(20_000), section: z.string().trim().max(200).nullable().optional() }), req.body);
    const { user, org } = await context(req);
    await canvas.assertWrite(user.id, channelId, org.id);
    return { canvas: await canvas.append(channelId, { text: body.text, section: body.section ?? null }, { kind: 'user', id: user.id }) };
  });

  app.get('/channels/:channelId/revisions', member, async (req) => {
    const { channelId } = parseRequest(params, req.params);
    const q = parseRequest(z.object({ before: z.coerce.number().int().min(1).optional(), limit: z.coerce.number().int().min(1).max(200).optional() }), req.query);
    const { user, org } = await context(req);
    await canvas.assertRead(user.id, channelId, org.id);
    return { revisions: await canvas.listRevisions(channelId, { ...(q.before ? { before: q.before } : {}), ...(q.limit ? { limit: q.limit } : {}) }) };
  });

  app.get('/channels/:channelId/revisions/:revision', member, async (req) => {
    const { channelId, revision } = parseRequest(params.extend({ revision: z.coerce.number().int().min(1) }), req.params);
    const { user, org } = await context(req);
    await canvas.assertRead(user.id, channelId, org.id);
    const rev = await canvas.getRevision(channelId, revision);
    if (!rev) throw new HttpError(404, 'not_found', sm('versionDoesNotExist', { revision }));
    return { revision: rev };
  });

  app.post('/channels/:channelId/restore', member, async (req) => {
    const { channelId } = parseRequest(params, req.params);
    const body = parseRequest(canvasRestoreBodySchema, req.body);
    const { user, org } = await context(req);
    await canvas.assertWrite(user.id, channelId, org.id);
    return written(await canvas.restore(channelId, body, { kind: 'user', id: user.id }));
  });

  app.post('/channels/:channelId/publish', member, async (req) => {
    const { channelId } = parseRequest(params, req.params);
    const body = parseRequest(canvasPublishBodySchema, req.body ?? {});
    const { user, org } = await context(req);
    await canvas.assertRead(user.id, channelId, org.id);
    return canvas.publish(channelId, { ...(body.scope ? { scope: body.scope } : {}), ...(body.title ? { title: body.title } : {}) }, user);
  });
}
