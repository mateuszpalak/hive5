import type { Actor, Id, KnowledgeDoc, KnowledgeDocType } from '@hive/contracts';
import { forbidden, notFound, sm } from '../../../sdk.ts';
import { canDelete, canEdit, canRead, visibility } from '../access.ts';
import { toActor, toDoc, type Row } from '../mapping.ts';
import type { DocRow, DocSummary, DocVersion, ScopeKind } from '../types.ts';
import { SUMMARY_COLS, UUID_RE, clampLimit, loadDocRow, nameOf, visibleSql, type KnowledgeDeps } from './deps.ts';

export interface ListDocsInput {
  orgId: Id;
  viewer: Actor;
  actingUserId?: Id;
  scope?: ScopeKind;
  projectId?: Id;
  ownerId?: Id;
  type?: KnowledgeDocType;
  tag?: string;
  limit?: number;
}

export interface DocDetail {
  doc: KnowledgeDoc;
  source: DocRow['source'];
  sourceSlug: string | null;
  sourceVersion: string | null;
  authorName: string;
  canEdit: boolean;
  canDelete: boolean;
  links: DocSummary[];
  backlinks: DocSummary[];
}

export function createDocBrowse(deps: Pick<KnowledgeDeps, 'db' | 'resolveViewer' | 'authorNames' | 'summarize'>) {
  const { db, resolveViewer, authorNames, summarize } = deps;

  async function listDocs(input: ListDocsInput): Promise<DocSummary[]> {
    const viewer = await resolveViewer(input.viewer, input.orgId, input.actingUserId);
    const vis = visibility(viewer);
    if (!vis) throw forbidden(sm('notMemberOrganization'));
    const limit = clampLimit(input.limit, 500, 1000);
    const owner = input.ownerId && UUID_RE.test(input.ownerId) ? input.ownerId : null;
    const rows = await db<Row[]>`
      SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
      WHERE d.org_id = ${input.orgId} AND ${visibleSql(db, vis)}
        ${input.scope ? db`AND d.scope_kind = ${input.scope}` : db``}
        ${input.projectId ? db`AND d.project_id = ${input.projectId}` : db``}
        ${owner ? db`AND (d.user_id = ${owner} OR d.agent_id = ${owner})` : db``}
        ${input.type ? db`AND d.type = ${input.type}` : db``}
        ${input.tag ? db`AND ${input.tag} = ANY(d.tags)` : db``}
      ORDER BY d.updated_at DESC
      LIMIT ${limit}`;
    return summarize(rows);
  }

  async function docDetail(docId: Id, actor: Actor): Promise<DocDetail> {
    const row = await loadDocRow(db, docId);
    if (!row) throw notFound(sm('documentDoesNotExist'));
    const viewer = await resolveViewer(actor, row.orgId);
    if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
    const vis = visibility(viewer)!;
    const linkRows = row.links.length
      ? await db<Row[]>`SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
          WHERE d.id = ANY(${row.links}::uuid[]) AND ${visibleSql(db, vis)}`
      : [];
    const order = new Map(row.links.map((id, i) => [id, i]));
    linkRows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    const backRows = await db<Row[]>`
      SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d JOIN knowledge_links l ON l.from_doc_id = d.id
      WHERE l.to_doc_id = ${row.id} AND ${visibleSql(db, vis)} ORDER BY d.updated_at DESC LIMIT 200`;
    const doc = toDoc(row);
    const [links, backlinks, names] = await Promise.all([summarize(linkRows), summarize(backRows), authorNames([doc.author])]);
    return {
      doc,
      source: row.source,
      sourceSlug: row.sourceSlug,
      sourceVersion: row.sourceVersion,
      authorName: nameOf(names, doc.author),
      canEdit: canEdit(row, viewer),
      canDelete: canDelete(row, viewer),
      links,
      backlinks,
    };
  }

  async function versions(docId: Id, actor: Actor): Promise<DocVersion[]> {
    const row = await loadDocRow(db, docId);
    if (!row) throw notFound(sm('documentDoesNotExist'));
    const viewer = await resolveViewer(actor, row.orgId);
    if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
    const rows = await db<(Omit<DocVersion, 'author' | 'authorName'> & { authorKind: Actor['kind']; authorId: Id | null })[]>`
      SELECT doc_id, version, type, title, body, tags, author_kind, author_id, message, created_at
      FROM knowledge_doc_versions WHERE doc_id = ${row.id} ORDER BY version DESC`;
    const actors = rows.map((r) => toActor(r.authorKind, r.authorId));
    const names = await authorNames(actors);
    return rows.map(({ authorKind: _k, authorId: _i, ...r }, i) => ({ ...r, author: actors[i]!, authorName: nameOf(names, actors[i]!) }));
  }

  return {
    async get(docId: Id): Promise<KnowledgeDoc | null> {
      const row = await loadDocRow(db, docId);
      return row ? toDoc(row) : null;
    },

    async readDoc(input: { docId: Id; viewer: Actor; actingUserId?: Id }): Promise<KnowledgeDoc | null> {
      const row = await loadDocRow(db, input.docId);
      if (!row) return null;
      const viewer = await resolveViewer(input.viewer, row.orgId, input.actingUserId);
      return canRead(row, viewer) ? toDoc(row) : null;
    },

    listDocs,
    docDetail,
    versions,

    async tags(orgId: Id, actor: Actor): Promise<{ tag: string; count: number }[]> {
      const vis = visibility(await resolveViewer(actor, orgId));
      if (!vis) throw forbidden(sm('notMemberOrganization'));
      return db<{ tag: string; count: number }[]>`
        SELECT t.tag, count(*)::int AS count
        FROM knowledge_docs d CROSS JOIN LATERAL unnest(d.tags) AS t(tag)
        WHERE d.org_id = ${orgId} AND ${visibleSql(db, vis)}
        GROUP BY t.tag ORDER BY count DESC, t.tag LIMIT 200`;
    },

    async treeCounts(orgId: Id, actor: Actor): Promise<{ scope: ScopeKind; projectId: Id | null; ownerId: Id | null; type: KnowledgeDocType; count: number }[]> {
      const vis = visibility(await resolveViewer(actor, orgId));
      if (!vis) throw forbidden(sm('notMemberOrganization'));
      return db`
        SELECT d.scope_kind AS scope, d.project_id, coalesce(d.user_id, d.agent_id) AS owner_id, d.type, count(*)::int AS count
        FROM knowledge_docs d
        WHERE d.org_id = ${orgId} AND ${visibleSql(db, vis)}
        GROUP BY 1, 2, 3, 4`;
    },
  };
}
