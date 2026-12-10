import type { Actor, CanvasDocument, CanvasRevision, CanvasRevisionSummary, CanvasService, CanvasWriteResult, Channel, Id, KnowledgeScope } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, forbidden, HttpError, notFound, sm } from '../../sdk.ts';
import { appendToSection, exceedsLimit, lineStats, normalizeBody } from './text.ts';
import { buildCanvasTools } from './tools.ts';
import type { CanvasPublishResult, CanvasRow, RevisionRow } from './types.ts';
import './types.ts';

/** Revisions kept per canvas (older ones are pruned on write). */
export const CANVAS_REVISIONS_KEPT = 500;

export type CanvasServiceImpl = CanvasService &
  Required<Pick<CanvasService, 'append' | 'restore' | 'listRevisions' | 'getRevision'>> & {
    /** channel (non-DM) of the org, or 404 */
    channelOf(channelId: Id, orgId?: Id): Promise<Channel>;
    assertRead(userId: Id, channelId: Id, orgId?: Id): Promise<Channel>;
    assertWrite(userId: Id, channelId: Id, orgId?: Id): Promise<Channel>;
    canWrite(userId: Id, channelId: Id): Promise<boolean>;
    /** PLQ-640 (D86): the canvas module is on in the org (the module switch, not the preview flag) */
    orgEnabled(orgId: Id): Promise<boolean>;
    publish(channelId: Id, input: { scope?: 'org' | 'project'; title?: string }, user: { id: Id }): Promise<CanvasPublishResult>;
  };

const toActor = (kind: Actor['kind'] | null, id: Id | null): Actor | null => {
  if (!kind) return null;
  if (kind === 'system') return { kind: 'system' };
  return id ? { kind, id } : null;
};

const actorCols = (actor: Actor) => ({ kind: actor.kind, id: actor.kind === 'system' ? null : actor.id });

export function toCanvas(row: CanvasRow): CanvasDocument {
  return {
    id: row.id,
    orgId: row.orgId,
    channelId: row.channelId,
    title: row.title,
    body: row.body,
    revision: row.revision,
    updatedBy: toActor(row.updatedByKind, row.updatedById),
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
    publishedDocId: row.publishedDocId,
    publishedAt: row.publishedAt,
  };
}

function toRevision(row: RevisionRow): CanvasRevision {
  return {
    canvasId: row.canvasId,
    revision: row.revision,
    title: row.title,
    body: row.body,
    author: toActor(row.authorKind, row.authorId),
    createdAt: row.createdAt,
    restoredFrom: row.restoredFrom,
  };
}

export function createCanvasService(ctx: ModuleContext): CanvasServiceImpl {
  const { db, bus } = ctx;

  const chat = () => {
    const c = ctx.services.optional('chat');
    if (!c) throw new HttpError(503, 'chat_unavailable', sm('chatModuleNotAvailable'));
    return c;
  };

  async function channelOf(channelId: Id, orgId?: Id): Promise<Channel> {
    const channel = await chat()
      .getChannel(channelId)
      .catch(() => null);
    if (!channel || (orgId && channel.orgId !== orgId)) throw notFound(sm('channelDoesNotExist'));
    if (channel.kind === 'dm' || channel.kind === 'group_dm') throw badRequest(sm('documentAvailableOnlyChannelsNotDirect'));
    return channel;
  }

  async function assertRead(userId: Id, channelId: Id, orgId?: Id): Promise<Channel> {
    const channel = await channelOf(channelId, orgId);
    if (!(await chat().canRead(userId, channelId))) throw notFound(sm('channelDoesNotExist'));
    return channel;
  }

  async function assertWrite(userId: Id, channelId: Id, orgId?: Id): Promise<Channel> {
    const channel = await assertRead(userId, channelId, orgId);
    if (channel.archivedAt) throw forbidden(sm('channelArchivedDocumentReadOnly'));
    if (!(await chat().canWrite(userId, channelId))) throw forbidden(sm('cannotEditDocumentChannel'));
    return channel;
  }

  /** existing row or a fresh revision-0 row (created lazily; races resolved by the UNIQUE key) */
  async function ensureRow(channel: Channel, q: Queryable = db): Promise<CanvasRow> {
    const [existing] = await q<CanvasRow[]>`SELECT * FROM canvas_documents WHERE channel_id = ${channel.id}`;
    if (existing) return existing;
    await q`
      INSERT INTO canvas_documents (org_id, channel_id, title) VALUES (${channel.orgId}, ${channel.id}, ${''})
      ON CONFLICT (channel_id) DO NOTHING`;
    const [row] = await q<CanvasRow[]>`SELECT * FROM canvas_documents WHERE channel_id = ${channel.id}`;
    return row!;
  }

  async function emitUpdated(row: CanvasRow, channel: Channel) {
    const canvas = toCanvas(row);
    const audience = channel.kind === 'public' ? [{ channel: channel.id }, { topic: `channel:${channel.id}` }] : [{ channel: channel.id }];
    await bus.emit('canvas.updated', { canvas }, { audience });
  }

  /**
   * The single write path: lock the row, compare revisions, store the new revision. `compute`
   * gets the locked current row and returns the new content (null = nothing to change).
   */
  async function write(
    channel: Channel,
    actor: Actor,
    opts: { expectedRevision: number | null; restoredFrom?: number | null; action: string },
    compute: (current: CanvasRow) => { body: string; title: string } | null,
  ): Promise<CanvasWriteResult> {
    const result = await db.begin(async (tx) => {
      const base = await ensureRow(channel, tx);
      const [current] = await tx<CanvasRow[]>`SELECT * FROM canvas_documents WHERE id = ${base.id} FOR UPDATE`;
      if (opts.expectedRevision !== null && current!.revision !== opts.expectedRevision) {
        return { ok: false as const, row: current!, before: current! };
      }
      const next = compute(current!);
      if (!next || (next.body === current!.body && next.title === current!.title)) return { ok: true as const, row: current!, before: current!, changed: false };
      if (exceedsLimit(next.body, next.title)) throw new HttpError(413, 'canvas_too_large', sm('documentTooLargeLimit256Kb'));
      const revision = current!.revision + 1;
      const who = actorCols(actor);
      const [row] = await tx<CanvasRow[]>`
        UPDATE canvas_documents SET title = ${next.title}, body = ${next.body}, revision = ${revision},
               updated_by_kind = ${who.kind}, updated_by_id = ${who.id}
        WHERE id = ${current!.id} RETURNING *`;
      await tx`
        INSERT INTO canvas_revisions (canvas_id, revision, title, body, author_kind, author_id, restored_from)
        VALUES (${current!.id}, ${revision}, ${next.title}, ${next.body}, ${who.kind}, ${who.id}, ${opts.restoredFrom ?? null})`;
      if (revision > CANVAS_REVISIONS_KEPT) {
        await tx`DELETE FROM canvas_revisions WHERE canvas_id = ${current!.id} AND revision <= ${revision - CANVAS_REVISIONS_KEPT}`;
      }
      return { ok: true as const, row: row!, before: current!, changed: true };
    });
    if (!result.ok) return { ok: false, conflict: { expectedRevision: opts.expectedRevision ?? 0, current: toCanvas(result.row) } };
    if (result.changed) {
      await emitUpdated(result.row, channel);
      const stats = lineStats(result.before.body, result.row.body);
      await ctx.audit({
        orgId: channel.orgId,
        actor,
        action: opts.action,
        target: `channel:${channel.id}`,
        data: { revision: result.row.revision, added: stats.added, removed: stats.removed, ...(opts.restoredFrom ? { restoredFrom: opts.restoredFrom } : {}) },
      });
    }
    return { ok: true, canvas: toCanvas(result.row) };
  }

  const service: CanvasServiceImpl = {
    channelOf,
    assertRead,
    assertWrite,

    async canWrite(userId, channelId) {
      try {
        await assertWrite(userId, channelId);
        return true;
      } catch {
        return false;
      }
    },

    async orgEnabled(orgId) {
      return (await ctx.services.optional('modules')?.isEnabled(orgId, 'canvas')) ?? true;
    },

    async get(channelId) {
      const channel = await channelOf(channelId);
      const [row] = await db<CanvasRow[]>`SELECT * FROM canvas_documents WHERE channel_id = ${channel.id}`;
      return toCanvas(row ?? (await ensureRow(channel)));
    },

    async set(channelId, input, actor) {
      const channel = await channelOf(channelId);
      const body = normalizeBody(input.body);
      return write(channel, actor, { expectedRevision: input.expectedRevision, action: 'canvas.update' }, (current) => ({
        body,
        title: input.title === undefined ? current.title : input.title.trim().slice(0, 200),
      }));
    },

    async append(channelId, input, actor) {
      const channel = await channelOf(channelId);
      if (!input.text.trim()) throw badRequest(sm('emptyTextAppend'));
      const res = await write(channel, actor, { expectedRevision: null, action: 'canvas.append' }, (current) => ({
        body: appendToSection(current.body, input.text, input.section ?? null),
        title: current.title,
      }));
      if (!res.ok) throw new Error('unreachable: append without expected revision');
      return res.canvas;
    },

    async restore(channelId, input, actor) {
      const channel = await channelOf(channelId);
      const old = await service.getRevision(channelId, input.revision);
      if (!old) throw notFound(sm('versionDoesNotExistRemovedHistory', { revision: input.revision }));
      return write(channel, actor, { expectedRevision: input.expectedRevision, restoredFrom: input.revision, action: 'canvas.restore' }, () => ({ body: old.body, title: old.title }));
    },

    async listRevisions(channelId, opts = {}): Promise<CanvasRevisionSummary[]> {
      const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
      const rows = await db<(Omit<RevisionRow, 'body'> & { size: number })[]>`
        SELECT r.canvas_id, r.revision, r.title, r.author_kind, r.author_id, r.restored_from, r.created_at, octet_length(r.body)::int AS size
        FROM canvas_revisions r JOIN canvas_documents d ON d.id = r.canvas_id
        WHERE d.channel_id = ${channelId} ${opts.before ? db`AND r.revision < ${opts.before}` : db``}
        ORDER BY r.revision DESC LIMIT ${limit}`;
      return rows.map((r) => ({
        canvasId: r.canvasId,
        revision: r.revision,
        title: r.title,
        author: toActor(r.authorKind, r.authorId),
        createdAt: r.createdAt,
        restoredFrom: r.restoredFrom,
        size: r.size,
      }));
    },

    async getRevision(channelId, revision) {
      const [row] = await db<RevisionRow[]>`
        SELECT r.* FROM canvas_revisions r JOIN canvas_documents d ON d.id = r.canvas_id
        WHERE d.channel_id = ${channelId} AND r.revision = ${revision}`;
      return row ? toRevision(row) : null;
    },

    async publish(channelId, input, user) {
      const knowledge = ctx.services.optional('knowledge');
      if (!knowledge) throw new HttpError(503, 'knowledge_unavailable', sm('knowledgeBaseNotAvailableServer'));
      // publishing writes into the knowledge base: at least the right to edit the document (not archived)
      const channel = await assertWrite(user.id, channelId);
      // PLQ-640 (D86): the knowledge module may be off in the org
      if ((await ctx.services.optional('modules')?.offIds(channel.orgId))?.includes('knowledge')) {
        throw new HttpError(404, 'module_off', sm('moduleOff', { module: 'knowledge' }), { module: 'knowledge' });
      }
      const canvas = await service.get(channelId);
      if (!canvas.body.trim()) throw badRequest(sm('documentEmptyThereNothingPublish'));
      const existing = canvas.publishedDocId ? await knowledge.get(canvas.publishedDocId).catch(() => null) : null;
      const usable = existing && existing.scope.orgId === channel.orgId ? existing : null;

      const kind = input.scope ?? (usable ? (usable.scope.kind === 'project' ? 'project' : 'org') : channel.projectId ? 'project' : 'org');
      // a private channel's document becomes readable for the whole org (or project); only the
      // channel owner or an admin decides that
      if (
        channel.kind === 'private' &&
        !(await chat()
          .canManage?.(user.id, channelId)
          .catch(() => false))
      ) {
        throw forbidden(sm('documentPrivateChannelPublishedChannelOwner'));
      }
      // republishing overwrites the published document: `knowledge.write` (author = the caller)
      // re-checks that the caller may edit it and refuses otherwise
      let scope: KnowledgeScope;
      if (kind === 'project') {
        const projectId = usable?.scope.kind === 'project' ? usable.scope.projectId : channel.projectId;
        if (!projectId) throw badRequest(sm('channelNotAssignedProjectChooseOrganization'));
        scope = { kind: 'project', orgId: channel.orgId, projectId };
      } else scope = { kind: 'org', orgId: channel.orgId };

      const title = input.title?.trim() || canvas.title.trim() || `Channel document #${channel.name}`;
      const tags = [...new Set([...(usable?.tags ?? []), 'canvas', `channel-${channel.name}`.slice(0, 60)])];
      const doc = await knowledge.write({
        ...(usable ? { id: usable.id } : {}),
        scope,
        type: usable?.type ?? 'note',
        title,
        body: canvas.body,
        tags,
        ...(usable ? { links: usable.links } : {}),
        author: { kind: 'user', id: user.id },
        message: `Published from the channel document #${channel.name} (version ${canvas.revision})`,
      });
      const [row] = await db<CanvasRow[]>`
        UPDATE canvas_documents SET published_doc_id = ${doc.id}, published_at = now(), published_revision = ${canvas.revision}
        WHERE id = ${canvas.id} RETURNING *`;
      await emitUpdated(row!, channel);
      await ctx.audit({ orgId: channel.orgId, actor: { kind: 'user', id: user.id }, action: 'canvas.publish', target: `channel:${channel.id}`, data: { docId: doc.id, revision: canvas.revision } });
      return {
        canvas: toCanvas(row!),
        doc: { id: doc.id, title: doc.title, version: doc.version, scope: doc.scope.kind, url: `/knowledge/doc/${doc.id}`, created: !usable },
      };
    },

    agentTools: (input) => buildCanvasTools(service, input),
  };
  return service;
}
