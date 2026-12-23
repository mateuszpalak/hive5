import { isUuid, type Actor, type Id, type KnowledgeDoc, type KnowledgeDocType, type KnowledgeScope, type KnowledgeWriteInput } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { badRequest, conflict, forbidden, notFound, projectArchived, sm } from '../../../sdk.ts';
import { canDelete, canEdit, canRead, canWriteScope, narrowsScope } from '../access.ts';
import { toDoc, toScope } from '../mapping.ts';
import { mergeLinks, normalizeTags } from '../text.ts';
import { ALL_DOC_TYPES } from '../types.ts';
import { loadDocRow, scopeColumns, type KnowledgeDeps } from './deps.ts';

export const MAX_TITLE = 300;
export const MAX_BODY = 500_000;

async function validateScope(ctx: ModuleContext, scope: KnowledgeScope): Promise<void> {
  if (!isUuid(scope.orgId)) throw badRequest(sm('invalidOrganization'));
  if (scope.kind === 'project') {
    const project = isUuid(scope.projectId) ? await ctx.identity.getProject(scope.projectId) : null;
    if (!project || project.orgId !== scope.orgId) throw badRequest(sm('projectDoesNotExistOrganization'));
    if (project.archivedAt) throw projectArchived();
  } else if (scope.kind === 'user') {
    if (!isUuid(scope.userId) || !(await ctx.auth.getOrgRole(scope.userId, scope.orgId))) throw badRequest(sm('userNotMemberOrganization'));
  } else if (scope.kind === 'agent') {
    if (!isUuid(scope.agentId)) throw badRequest(sm('invalidAgent'));
  }
}

async function validLinks(sql: Queryable, orgId: Id, ids: Id[]): Promise<Id[]> {
  const candidates = ids.filter(isUuid);
  if (candidates.length === 0) return [];
  const rows = await sql<{ id: Id }[]>`SELECT id FROM knowledge_docs WHERE org_id = ${orgId} AND id = ANY(${candidates}::uuid[])`;
  const ok = new Set(rows.map((r) => r.id));
  return candidates.filter((id) => ok.has(id));
}

async function replaceLinks(sql: Queryable, docId: Id, links: Id[]): Promise<void> {
  await sql`DELETE FROM knowledge_links WHERE from_doc_id = ${docId}`;
  for (const [i, to] of links.entries()) {
    await sql`INSERT INTO knowledge_links (from_doc_id, to_doc_id, created_at)
      VALUES (${docId}, ${to}, now() + make_interval(secs => ${i / 1000})) ON CONFLICT DO NOTHING`;
  }
}

async function insertVersion(sql: Queryable, r: { id: Id; version: number; type: string; title: string; body: string; tags: string[] }, author: Actor, message: string) {
  await sql`INSERT INTO knowledge_doc_versions (doc_id, version, type, title, body, tags, author_kind, author_id, message)
    VALUES (${r.id}, ${r.version}, ${r.type}, ${r.title}, ${r.body}, ${r.tags}::text[], ${author.kind}, ${author.id ?? null}, ${message.slice(0, 500)})`;
}

function validateContent(input: { title: string; body: string; type: KnowledgeDocType }) {
  const title = input.title.trim();
  if (!title) throw badRequest(sm('titleRequired'));
  if (title.length > MAX_TITLE) throw badRequest(sm('titleMostCharacters', { MAX_TITLE }));
  if (input.body.length > MAX_BODY) throw badRequest(sm('documentTooLarge'));
  if (!(ALL_DOC_TYPES as readonly string[]).includes(input.type)) throw badRequest(sm('unknownDocumentType'));
  return title;
}

export function createDocWriter(deps: Pick<KnowledgeDeps, 'ctx' | 'db' | 'resolveViewer' | 'assertDocWritable' | 'emitDoc'>) {
  const { ctx, db, resolveViewer, assertDocWritable, emitDoc } = deps;

  async function write(input: KnowledgeWriteInput): Promise<KnowledgeDoc> {
    const title = validateContent(input);
    const tags = normalizeTags(input.tags);
    const scope = input.scope;
    const viewer = await resolveViewer(input.author, scope.orgId, input.actingUserId);
    if (input.author.kind === 'user' && !viewer.role) throw forbidden(sm('notMemberOrganization'));
    await validateScope(ctx, scope);
    const cols = scopeColumns(scope);
    const author = input.author;
    const message = input.message?.trim() ?? '';

    const result = await db.begin(async (tx) => {
      if (input.id) {
        const existing = await loadDocRow(tx, input.id, true);
        if (!existing || !canRead(existing, viewer)) throw notFound(sm('documentDoesNotExist'));
        await assertDocWritable(existing);
        if (!canEdit(existing, viewer)) {
          throw forbidden(existing.source === 'marketplace' ? sm('marketplaceGuidelinesReadOnly') : sm('noPermissionEditDocument'));
        }
        const target = { orgId: scope.orgId, ...cols };
        if (scope.orgId !== existing.orgId) throw badRequest(sm('documentCannotMovedAnotherOrganization'));
        if (!canWriteScope(target, input.type, viewer)) throw forbidden(sm('noPermissionWriteScope'));
        if (narrowsScope(existing.scopeKind, cols.scopeKind) && !canDelete(existing, viewer)) throw forbidden(sm('noPermissionWriteScope'));
        if (input.expectedVersion !== undefined && input.expectedVersion !== existing.version) {
          throw conflict(sm('documentChangedMeantimeCurrentVersionRefresh', { version: existing.version }));
        }
        const links = await validLinks(tx, scope.orgId, mergeLinks(input.links ?? existing.links, input.body, existing.id));
        const same =
          existing.title === title &&
          existing.body === input.body &&
          existing.type === input.type &&
          existing.scopeKind === cols.scopeKind &&
          existing.projectId === cols.projectId &&
          existing.userId === cols.userId &&
          existing.agentId === cols.agentId &&
          existing.tags.join('\u0000') === tags.join('\u0000') &&
          existing.links.join(',') === links.join(',');
        if (same) return { doc: toDoc(existing), change: null };
        const version = existing.version + 1;
        await tx`
          UPDATE knowledge_docs SET
            scope_kind = ${cols.scopeKind}, project_id = ${cols.projectId}, user_id = ${cols.userId}, agent_id = ${cols.agentId},
            type = ${input.type}, title = ${title}, body = ${input.body}, tags = ${tags}::text[], version = ${version}
          WHERE id = ${existing.id}`;
        await insertVersion(tx, { id: existing.id, version, type: input.type, title, body: input.body, tags }, author, message);
        await replaceLinks(tx, existing.id, links);
        const row = (await loadDocRow(tx, existing.id))!;
        return { doc: toDoc(row), change: 'updated' as const };
      }

      if (!canWriteScope({ orgId: scope.orgId, ...cols }, input.type, viewer)) {
        throw forbidden(input.type === 'guideline' ? sm('onlyAdminCreatesGuidelines') : sm('noPermissionWriteScope'));
      }
      const [created] = await tx<{ id: Id }[]>`
        INSERT INTO knowledge_docs (org_id, scope_kind, project_id, user_id, agent_id, type, title, body, tags, author_kind, author_id)
        VALUES (${scope.orgId}, ${cols.scopeKind}, ${cols.projectId}, ${cols.userId}, ${cols.agentId}, ${input.type}, ${title},
                ${input.body}, ${tags}::text[], ${author.kind}, ${author.id ?? null})
        RETURNING id`;
      const id = created!.id;
      await insertVersion(tx, { id, version: 1, type: input.type, title, body: input.body, tags }, author, message || 'Document created');
      await replaceLinks(tx, id, await validLinks(tx, scope.orgId, mergeLinks(input.links, input.body, id)));
      const row = (await loadDocRow(tx, id))!;
      return { doc: toDoc(row), change: 'created' as const };
    });

    if (result.change) {
      await emitDoc(result.doc, result.change);
      if (result.change === 'created') {
        await ctx.audit({ orgId: scope.orgId, actor: author, action: 'knowledge.doc.created', target: result.doc.id, data: { type: result.doc.type, scope: scope.kind } });
      }
    }
    return result.doc;
  }

  return { write };
}

export function createDocEdits(deps: Pick<KnowledgeDeps, 'ctx' | 'db' | 'resolveViewer' | 'assertDocWritable' | 'emitDoc'>, writer: ReturnType<typeof createDocWriter>) {
  const { ctx, db, resolveViewer, assertDocWritable, emitDoc } = deps;

  async function deleteDoc(input: { docId: Id; actor: Actor; actingUserId?: Id }): Promise<KnowledgeDoc> {
    const row = await loadDocRow(db, input.docId);
    if (!row) throw notFound(sm('documentDoesNotExist'));
    const viewer = await resolveViewer(input.actor, row.orgId, input.actingUserId);
    if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
    if (!canDelete(row, viewer)) throw forbidden(row.source === 'marketplace' ? sm('uninstallGuidelinesInMarketplace') : sm('noPermissionDeleteDocument'));
    await assertDocWritable(row);
    await db`DELETE FROM knowledge_docs WHERE id = ${row.id}`;
    const doc = toDoc(row);
    await emitDoc(doc, 'deleted');
    await ctx.audit({ orgId: row.orgId, actor: input.actor, action: 'knowledge.doc.deleted', target: row.id, data: { title: row.title } });
    return doc;
  }

  async function restoreVersion(docId: Id, version: number, actor: Actor): Promise<KnowledgeDoc> {
    const row = await loadDocRow(db, docId);
    if (!row) throw notFound(sm('documentDoesNotExist'));
    const viewer = await resolveViewer(actor, row.orgId);
    if (!canRead(row, viewer)) throw notFound(sm('documentDoesNotExist'));
    const [v] = await db<{ type: KnowledgeDocType; title: string; body: string; tags: string[] }[]>`
      SELECT type, title, body, tags FROM knowledge_doc_versions WHERE doc_id = ${row.id} AND version = ${version}`;
    if (!v) throw notFound(sm('theVersionDoesNotExist'));
    return writer.write({
      id: row.id,
      scope: toScope(row),
      type: v.type,
      title: v.title,
      body: v.body,
      tags: v.tags,
      links: row.links,
      author: actor,
      expectedVersion: row.version,
      message: `Restored version ${version}`,
    });
  }

  return { deleteDoc, restoreVersion };
}
