import { readFile } from 'node:fs/promises';
import { isAbsolute, relative, resolve } from 'node:path';
import type { Id, KnowledgeDoc } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { normalizeTags } from './text.ts';
import { toDoc } from './mapping.ts';
import type { DocRow } from './types.ts';

const DOC_COLS = `d.id, d.org_id, d.scope_kind, d.project_id, d.user_id, d.agent_id, d.type, d.title, d.body, d.tags,
  d.author_kind, d.author_id, d.version, d.source, d.source_slug, d.source_version, d.created_at, d.updated_at,
  '{}'::uuid[] AS links`;

export interface GuidelineChange {
  doc: KnowledgeDoc;
  change: 'created' | 'updated' | 'deleted';
}

/** Resolve `entry` inside `dir`, refusing paths that escape it. */
export function resolveEntry(dir: string, entry: string): string | null {
  const full = resolve(dir, entry);
  const rel = relative(resolve(dir), full);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return null;
  return full;
}

interface GuidelineManifest {
  name?: unknown;
  description?: unknown;
  tags?: unknown;
  guideline?: { entry?: unknown; appliesTo?: unknown };
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
}

/**
 * Materialize installed (enabled) marketplace guidelines of an org as read-only org-scope
 * guideline documents (source = 'marketplace'), so they are searchable, linkable and part of
 * `guidelinesFor`. Uninstalled/disabled ones are removed. Cheap when nothing changed (compares
 * installed versions before touching files).
 */
export async function syncMarketplaceGuidelines(ctx: ModuleContext, orgId: Id): Promise<GuidelineChange[]> {
  const marketplace = ctx.services.optional('marketplace');
  if (!marketplace) return [];
  const installed = (await marketplace.getInstalled({ orgId, kind: 'guideline' })).filter((i) => i.enabled);
  const { db } = ctx;
  const existing = await db.unsafe<(DocRow & { links: Id[] })[]>(
    `SELECT ${DOC_COLS} FROM knowledge_docs d WHERE d.org_id = $1 AND d.source = 'marketplace'`,
    [orgId],
  );
  const bySlug = new Map(existing.map((r) => [r.sourceSlug ?? '', r]));
  const changes: GuidelineChange[] = [];

  for (const inst of installed) {
    const current = bySlug.get(inst.slug);
    bySlug.delete(inst.slug);
    if (current && current.sourceVersion === inst.version) continue;
    const item = await marketplace.getInstalledItem({ orgId, kind: 'guideline', slug: inst.slug });
    if (!item) continue;
    const manifest = item.manifest as GuidelineManifest;
    const entry = typeof manifest.guideline?.entry === 'string' ? manifest.guideline.entry : 'GUIDELINE.md';
    const file = resolveEntry(item.dir, entry);
    if (!file) {
      ctx.log.warn({ slug: inst.slug, entry }, 'guideline entry outside of its directory; skipped');
      continue;
    }
    let body: string;
    try {
      body = await readFile(file, 'utf8');
    } catch (err) {
      ctx.log.warn({ err, slug: inst.slug, file }, 'cannot read guideline file');
      continue;
    }
    const title = (typeof manifest.name === 'string' && manifest.name.trim()) || inst.slug;
    const tags = normalizeTags([...strings(manifest.tags), ...strings(manifest.guideline?.appliesTo), 'marketplace']);
    const message = `Marketplace: ${inst.slug}@${inst.version}`;

    const row = await db.begin(async (tx) => {
      const [saved] = await tx<{ id: Id; version: number }[]>`
        INSERT INTO knowledge_docs (org_id, scope_kind, type, title, body, tags, author_kind, source, source_slug, source_version)
        VALUES (${orgId}, 'org', 'guideline', ${title.slice(0, 300)}, ${body}, ${tags}::text[], 'system', 'marketplace', ${inst.slug}, ${inst.version})
        ON CONFLICT (org_id, source_slug) WHERE source = 'marketplace' DO UPDATE SET
          title = EXCLUDED.title, body = EXCLUDED.body, tags = EXCLUDED.tags,
          source_version = EXCLUDED.source_version, version = knowledge_docs.version + 1
        RETURNING id, version`;
      await tx`
        INSERT INTO knowledge_doc_versions (doc_id, version, type, title, body, tags, author_kind, message)
        VALUES (${saved!.id}, ${saved!.version}, 'guideline', ${title.slice(0, 300)}, ${body}, ${tags}::text[], 'system', ${message})
        ON CONFLICT DO NOTHING`;
      const [r] = await tx.unsafe<(DocRow & { links: Id[] })[]>(`SELECT ${DOC_COLS} FROM knowledge_docs d WHERE d.id = $1`, [saved!.id]);
      return r!;
    });
    changes.push({ doc: toDoc(row), change: current ? 'updated' : 'created' });
  }

  for (const stale of bySlug.values()) {
    await db`DELETE FROM knowledge_docs WHERE id = ${stale.id}`;
    changes.push({ doc: toDoc(stale), change: 'deleted' });
  }
  return changes;
}
