import { z } from 'zod';
import { runShareBodySchema, type Id, type RunShare, type RunSharesResponse } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound, sm } from '../../sdk.ts';
import { createRunAccess, runChannelId, type RunAccessTarget } from './access.ts';
import * as repo from './repo.ts';

const uuid = z.string().uuid('Invalid identifier');

interface ShareRow {
  id: Id;
  runId: Id;
  sharedWithUserId: Id | null;
  channelId: Id | null;
  sharedBy: Id | null;
  createdAt: string;
  userName: string | null;
}

/**
 * PLQ-615 (PLQ-604 a2, D66): "Share" a run with a person or a channel (mounted at /api/agents).
 *
 * - `GET /runs/:runId/shares`: whoever reads the run's content sees who else does through a share;
 * - `POST /runs/:runId/shares {userId} | {channelId}`: the person who started the run, or the
 *   executor of a handed-off run; a person of the run's org, or a channel of the org the sharer
 *   reads (its current readers then read the run); idempotent per target;
 * - `DELETE /runs/:runId/shares/:shareId`: the same people take a share back.
 *
 * A run from a DM / group DM is never shared: its content stays with the conversation (D11).
 * Sharing and unsharing are audited (`agent.run.shared`, `agent.run.unshared`).
 */
export function registerRunShareRoutes(ctx: ModuleContext): void {
  const { app, auth, db } = ctx;
  const signedIn = { preHandler: auth.requireUser };
  const access = createRunAccess(ctx);

  /** a run whose content the caller reads (else 404, as every content route) */
  async function readableRun(req: FastifyRequest) {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const user = auth.user(req);
    const run = await repo.getRun(db, runId);
    if (!run || !(await access.canRead(user.id, run))) throw notFound(sm('runNotFound'));
    return { run, user };
  }

  const canShare = (run: { actingUserId: Id; executorUserId?: Id | null }, userId: Id) => run.actingUserId === userId || run.executorUserId === userId;

  /** the run's own channel, and whether it is a private conversation */
  async function runChannel(run: RunAccessTarget) {
    const channelId = runChannelId(run);
    if (!channelId) return null;
    const channel = await ctx.services
      .optional('chat')
      ?.getChannel(channelId)
      .catch(() => null);
    // an unknown channel counts as private: nothing leaves it
    if (!channel) return { id: channelId, name: '', direct: true };
    return { id: channel.id, name: channel.name, direct: channel.kind === 'dm' || channel.kind === 'group_dm' };
  }

  async function listShares(runId: Id): Promise<RunShare[]> {
    const rows = await db<ShareRow[]>`
      SELECT s.id, s.run_id, s.shared_with_user_id, s.channel_id, s.shared_by, s.created_at,
             nullif(coalesce(nullif(u.name, ''), u.email), '') AS user_name
        FROM agent_run_shares s
        LEFT JOIN users u ON u.id = s.shared_with_user_id
       WHERE s.run_id = ${runId}
       ORDER BY s.created_at, s.id`;
    const chat = ctx.services.optional('chat');
    return Promise.all(
      rows.map(async (r) => ({
        id: r.id,
        runId: r.runId,
        userId: r.sharedWithUserId,
        channelId: r.channelId,
        name: r.channelId ? ((await chat?.getChannel(r.channelId).catch(() => null))?.name ?? null) : r.userName,
        sharedBy: r.sharedBy,
        createdAt: r.createdAt,
      })),
    );
  }

  app.get('/runs/:runId/shares', signedIn, async (req): Promise<RunSharesResponse> => {
    const { run, user } = await readableRun(req);
    const channel = await runChannel(run);
    return {
      shares: await listShares(run.id),
      canShare: canShare(run, user.id) && !channel?.direct,
      blocked: channel?.direct ? 'direct' : null,
      channel: channel && !channel.direct && channel.name ? { id: channel.id, name: channel.name } : null,
    };
  });

  app.post('/runs/:runId/shares', signedIn, async (req) => {
    const { run, user } = await readableRun(req);
    if (!canShare(run, user.id)) throw forbidden(sm('runShareOnlyStarter'));
    if ((await runChannel(run))?.direct) throw badRequest(sm('runShareDirect'));
    const body = runShareBodySchema.parse(req.body);

    let target: { userId: Id | null; channelId: Id | null };
    if ('userId' in body) {
      if (!(await auth.getOrgRole(body.userId, run.orgId))) throw notFound(sm('runShareTargetNotFound'));
      if (body.userId === run.actingUserId || body.userId === run.executorUserId) throw badRequest(sm('runShareAlreadyReads'));
      target = { userId: body.userId, channelId: null };
    } else {
      const chat = ctx.services.optional('chat');
      const channel = chat ? await chat.getChannel(body.channelId).catch(() => null) : null;
      // the sharer names only a channel of the run's org they read themselves
      if (!chat || !channel || channel.orgId !== run.orgId || !(await chat.canRead(user.id, channel.id).catch(() => false))) throw notFound(sm('runShareTargetNotFound'));
      target = { userId: null, channelId: channel.id };
    }

    const [inserted] = await db<{ id: Id }[]>`
      INSERT INTO agent_run_shares (org_id, run_id, shared_with_user_id, channel_id, shared_by)
      VALUES (${run.orgId}, ${run.id}, ${target.userId}, ${target.channelId}, ${user.id})
      ON CONFLICT DO NOTHING
      RETURNING id`;
    if (inserted) {
      await ctx.audit({
        orgId: run.orgId,
        actor: { kind: 'user', id: user.id },
        action: 'agent.run.shared',
        target: run.id,
        data: { shareId: inserted.id, ...(target.userId ? { userId: target.userId } : { channelId: target.channelId }) },
      });
    }
    const shares = await listShares(run.id);
    const share = shares.find((s) => (target.userId ? s.userId === target.userId : s.channelId === target.channelId));
    if (!share) throw notFound(sm('runShareNotFound'));
    return { share };
  });

  app.delete('/runs/:runId/shares/:shareId', signedIn, async (req) => {
    const { run, user } = await readableRun(req);
    const { shareId } = z.object({ runId: uuid, shareId: uuid }).parse(req.params);
    if (!canShare(run, user.id)) throw forbidden(sm('runShareOnlyStarter'));
    const [removed] = await db<{ sharedWithUserId: Id | null; channelId: Id | null }[]>`
      DELETE FROM agent_run_shares WHERE id = ${shareId} AND run_id = ${run.id}
      RETURNING shared_with_user_id, channel_id`;
    if (!removed) throw notFound(sm('runShareNotFound'));
    await ctx.audit({
      orgId: run.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'agent.run.unshared',
      target: run.id,
      data: { shareId, ...(removed.sharedWithUserId ? { userId: removed.sharedWithUserId } : { channelId: removed.channelId }) },
    });
    return { ok: true as const };
  });
}
