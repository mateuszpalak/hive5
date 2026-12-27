import { z } from 'zod';
import {
  EXTERNAL_WORKSPACE_RUNNER_FEATURES,
  LOCAL_LIVE_RUNNER_FEATURES,
  localLiveAttachRequestSchema,
  localLiveInputRequestSchema,
  localLiveResizeRequestSchema,
  localSessionScreenQuerySchema,
  localSessionsQuerySchema,
  type Id,
  type StoredDevice,
  type LocalLiveAttachResponse,
  type LocalSessionScreenResponse,
  type LocalSessionsResponse,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { badRequest, forbidden, notFound, sm, parseRequest } from '../../sdk.ts';
import { LIVE_SOURCES, type LiveSource } from './live.ts';
import { IMPORT_OFF_MESSAGE, localView, supportsAll, type WorkspaceRuntime } from './runtime.ts';

export const BASE = '/api/runners';
export const idParams = z.object({ id: z.string().uuid() });

const liveParams = z.object({ id: z.string().uuid(), attachId: z.string().min(1).max(100) });

const liveSource = (sessionId: string): LiveSource => LIVE_SOURCES.find((source) => sessionId.startsWith(`${source}:`)) ?? 'herdr';

const LIVE_NOT_SUPPORTED_MESSAGE: Record<LiveSource, ReturnType<typeof sm>> = {
  herdr: sm('deviceCoreOutdatedLive'),
  orca: sm('orcaLiveNotSupported'),
  rex: sm('deviceCoreOutdatedLive'),
};

export function registerLocalSessionRoutes(rt: WorkspaceRuntime): void {
  const { ctx, devices, member } = rt;
  const app = ctx.rootApp;

  app.get(`${BASE}/local-sessions`, member, async (req): Promise<LocalSessionsResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { source } = parseRequest(localSessionsQuerySchema, req.query);
    if (!(await rt.workspaceOn(source, org.id, user.id))) return { devices: [] };
    const own = (await devices.ownDevices(org.id, user.id)).filter((d) => d.ownerId === user.id && d.integrations?.[source]?.import);
    return { devices: own.map((d) => localView(devices, d, source)) };
  });

  app.get(`${BASE}/local-sessions/:id/screen`, member, async (req): Promise<LocalSessionScreenResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const { sessionId, lines, source } = parseRequest(localSessionScreenQuerySchema, req.query);
    const d = await rt.loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSeesLocalSessions'));
    await rt.assertWorkspaceOn(source, org.id, user.id);
    if (!d.integrations?.[source]?.import) throw badRequest(IMPORT_OFF_MESSAGE[source]);
    if (!devices.localSessions(id, source)?.sessions.some((s) => s.id === sessionId)) throw notFound(sm('noSuchSessionMayEnded'));
    return { text: await devices.readLocal(id, sessionId, lines) };
  });

  registerLiveRoutes(rt);
}

function registerLiveRoutes(rt: WorkspaceRuntime): void {
  const { ctx, devices, live, member } = rt;
  const app = ctx.rootApp;

  async function ownLiveDevice(req: FastifyRequest, id: Id, source: LiveSource): Promise<{ device: StoredDevice; userId: Id; orgId: Id }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const device = await rt.loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSeesLocalSessions'));
    await rt.assertWorkspaceOn(source, org.id, user.id);
    if (!device.integrations?.[source]?.import) throw badRequest(IMPORT_OFF_MESSAGE[source]);
    return { device, userId: user.id, orgId: org.id };
  }

  const viewSource = (attachId: string): LiveSource => live.sourceOf(attachId) ?? 'herdr';

  app.post(`${BASE}/local-sessions/:id/live`, { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<LocalLiveAttachResponse> => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(localLiveAttachRequestSchema, req.body ?? {});
    const source = liveSource(body.sessionId);
    const { userId, orgId } = await ownLiveDevice(req, id, source);
    if (!devices.isOnline(id)) throw badRequest(sm('deviceOfflineStartHive5App'));
    if (!supportsAll(devices, id, LOCAL_LIVE_RUNNER_FEATURES)) throw badRequest(sm('deviceCoreOutdatedLive'));
    if (!supportsAll(devices, id, EXTERNAL_WORKSPACE_RUNNER_FEATURES[source].live)) throw badRequest(LIVE_NOT_SUPPORTED_MESSAGE[source]);
    const session = devices.localSessions(id, source)?.sessions.find((s) => s.id === body.sessionId);
    if (!session) throw notFound(sm('noSuchSessionMayEnded'));
    const keepSize = source === 'orca' ? true : body.keepSize;
    return live.open({ userId, orgId, deviceId: id, sessionId: session.id, agent: session.agent, mode: body.mode, cols: body.cols, rows: body.rows, keepSize, source });
  });

  app.post(`${BASE}/local-sessions/:id/live/:attachId/input`, { ...member, config: { rateLimit: { max: 1500, timeWindow: '1 minute' } } }, async (req) => {
    const { id, attachId } = parseRequest(liveParams, req.params);
    const { data } = parseRequest(localLiveInputRequestSchema, req.body);
    const { userId } = await ownLiveDevice(req, id, viewSource(attachId));
    live.input(userId, id, attachId, data);
    return { ok: true };
  });

  app.post(`${BASE}/local-sessions/:id/live/:attachId/resize`, { ...member, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const { id, attachId } = parseRequest(liveParams, req.params);
    const { cols, rows } = parseRequest(localLiveResizeRequestSchema, req.body);
    const { userId } = await ownLiveDevice(req, id, viewSource(attachId));
    live.resize(userId, id, attachId, cols, rows);
    return { ok: true };
  });

  app.post(`${BASE}/local-sessions/:id/live/:attachId/keepalive`, { ...member, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { id, attachId } = parseRequest(liveParams, req.params);
    const { userId } = await ownLiveDevice(req, id, viewSource(attachId));
    live.keepalive(userId, id, attachId);
    return { ok: true };
  });

  app.delete(`${BASE}/local-sessions/:id/live/:attachId`, member, async (req) => {
    const { id, attachId } = parseRequest(liveParams, req.params);
    const user = ctx.auth.user(req);
    await rt.loadDevice(ctx.auth.org(req).id, id);
    await live.close(user.id, id, attachId);
    return { ok: true };
  });
}
