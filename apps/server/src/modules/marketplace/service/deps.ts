import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Id } from '@hive/contracts';
import type { SettingsField } from '@hive/plugin-sdk';
import { MANIFEST_FILE } from '@hive/plugin-sdk/node';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { resolveItemFile } from '../../../sdk.ts';
import { loadCatalog, type CatalogIndex, type CatalogLoadError, type CatalogVersion } from '../catalog.ts';
import { automationFileSchema } from '../formats.ts';
import { parseCatalogManifest, type CatalogManifest } from '../channel-template.ts';
import { KIND_DIRS, type CatalogKind } from '../kinds.ts';
import { marketplaceSecretBox } from '../secrets.ts';
import type { InstallationRow, OrgVersionRow } from './views.ts';

export type MarketplaceDeps = ReturnType<typeof createMarketplaceDeps>;

function createCatalogStore(ctx: ModuleContext) {
  const { db, log } = ctx;
  let builtin: { index: CatalogIndex; errors: CatalogLoadError[]; loadedAt: string } | null = null;
  let loading: Promise<{ index: CatalogIndex; errors: CatalogLoadError[]; loadedAt: string }> | null = null;

  async function catalog() {
    if (builtin) return builtin;
    loading ??= (async () => {
      const { index, errors } = await loadCatalog({ catalogDir: ctx.config.catalogDir, pluginsDir: ctx.config.pluginsDir });
      for (const e of errors) log.warn({ dir: e.dir, error: e.error }, 'invalid marketplace item skipped');
      builtin = { index, errors, loadedAt: new Date().toISOString() };
      return builtin;
    })().finally(() => {
      loading = null;
    });
    return loading;
  }

  async function reloadCatalog() {
    builtin = null;
    const c = await catalog();
    await ctx.plugins.scan().catch((err: unknown) => log.warn({ err }, 'plugin rescan failed'));
    return { items: c.index.latestAll().length, errors: c.errors };
  }

  function orgItemDir(orgId: Id, kind: CatalogKind, slug: string, version: string): string {
    return join(ctx.dataDir, 'orgs', orgId, KIND_DIRS[kind], slug, version);
  }

  async function materializeOrgVersion(orgId: Id, row: OrgVersionRow): Promise<string> {
    const dir = orgItemDir(orgId, row.kind, row.slug, row.version);
    const manifest = `${JSON.stringify({ ...row.manifest, sha256: row.sha256 }, null, 2)}\n`;
    const isCurrent = async () => (await readFile(join(dir, MANIFEST_FILE), 'utf8').catch(() => null)) === manifest;
    if (await isCurrent()) return dir;
    const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
    await rm(tmp, { recursive: true, force: true });
    for (const [path, content] of Object.entries(row.files)) {
      if (path.includes('..') || path.startsWith('/')) continue;
      const full = join(tmp, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
    }
    await mkdir(tmp, { recursive: true });
    await writeFile(join(tmp, MANIFEST_FILE), manifest);
    await mkdir(dirname(dir), { recursive: true });
    try {
      if (!(await isCurrent())) await rm(dir, { recursive: true, force: true });
      await rename(tmp, dir);
    } catch (err) {
      await rm(tmp, { recursive: true, force: true });
      if (!(await isCurrent())) throw err;
    }
    return dir;
  }

  async function removeOrgItemFiles(orgId: Id, kind: CatalogKind, slug: string): Promise<void> {
    await rm(join(ctx.dataDir, 'orgs', orgId, KIND_DIRS[kind], slug), { recursive: true, force: true });
  }

  async function orgVersions(orgId: Id, q: Queryable = db): Promise<CatalogVersion[]> {
    const rows = await q<OrgVersionRow[]>`
      SELECT id, kind, slug, version, manifest, files, sha256 FROM marketplace_org_items
      WHERE org_id = ${orgId} AND status = 'published'`;
    const out: CatalogVersion[] = [];
    for (const r of rows) {
      try {
        const manifest = parseCatalogManifest(r.manifest);
        out.push({
          kind: r.kind,
          slug: r.slug,
          version: r.version,
          manifest,
          raw: r.manifest,
          dir: orgItemDir(orgId, r.kind, r.slug, r.version),
          sha256: r.sha256,
          source: 'org',
          codeDir: null,
          orgItemId: r.id,
        });
      } catch (err) {
        log.warn({ err, id: r.id }, 'invalid org item manifest skipped');
      }
    }
    return out;
  }

  async function orgIndex(orgId: Id, q: Queryable = db): Promise<CatalogIndex> {
    const { index } = await catalog();
    const own = await orgVersions(orgId, q);
    return index.with(own.filter((v) => !index.has(v.kind, v.slug)));
  }

  return { catalog, reloadCatalog, orgItemDir, materializeOrgVersion, removeOrgItemFiles, orgIndex };
}

function createItemFiles(ctx: ModuleContext, store: ReturnType<typeof createCatalogStore>) {
  const { db, log } = ctx;
  const { orgIndex, materializeOrgVersion } = store;

  async function installedRows(orgId: Id, q: Queryable = db): Promise<InstallationRow[]> {
    return q<InstallationRow[]>`SELECT * FROM installations WHERE org_id = ${orgId} ORDER BY kind, slug`;
  }

  async function getRow(orgId: Id, kind: CatalogKind, slug: string, q: Queryable = db): Promise<InstallationRow | null> {
    const [row] = await q<InstallationRow[]>`SELECT * FROM installations WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug}`;
    return row ?? null;
  }

  async function settingsFieldsFor(orgId: Id, kind: CatalogKind, slug: string, version?: string): Promise<SettingsField[]> {
    const index = await orgIndex(orgId);
    const entry = version ? index.get(kind, slug, version) : index.latest(kind, slug);
    if (entry?.manifest.kind === 'app' && entry.manifest.app.settings.length) return entry.manifest.app.settings;
    if (entry?.codeDir && entry.manifest.kind === 'app') {
      try {
        return (await ctx.plugins.getApp(slug, entry.version)).settingsFields;
      } catch {}
    }
    if (entry && entry.manifest.kind === 'automation') {
      try {
        const dir = await dirFor(orgId, entry);
        const path = await itemFile(dir, entry.manifest.automation.entry, entry);
        if (!path) return [];
        const raw = JSON.parse(await readFile(path, 'utf8')) as unknown;
        const file = automationFileSchema.safeParse(raw);
        if (file.success) {
          return file.data.settings.map((st) => ({
            key: st.key,
            label: st.label,
            type: st.type,
            required: st.required,
            ...(st.help ? { help: st.help } : {}),
            ...(st.default !== undefined ? { default: st.default } : {}),
          }));
        }
        log.warn({ slug, issues: file.error.issues }, 'automation.json settings are invalid');
      } catch (err) {
        log.warn({ err, slug }, 'cannot read automation settings');
      }
    }
    return [];
  }

  async function resolvedManifest(entry: CatalogVersion, dir: string): Promise<CatalogManifest> {
    const m = entry.manifest;
    if (m.kind === 'agent' && !m.agent.instructions && m.agent.instructionsFile) {
      const file = await itemFile(dir, m.agent.instructionsFile, entry);
      if (file) return { ...m, agent: { ...m.agent, instructions: await readFile(file, 'utf8') } };
    }
    return m;
  }

  async function itemFile(dir: string, name: string, item: { kind: CatalogKind; slug: string; version: string }): Promise<string | null> {
    const file = await resolveItemFile(dir, name);
    if (file.ok) return file.path;
    if (file.reason !== 'missing')
      log.warn({ kind: item.kind, slug: item.slug, version: item.version, entry: name, reason: file.reason }, 'manifest entry is not a file inside the item directory; skipping it');
    return null;
  }

  async function dirFor(orgId: Id, entry: CatalogVersion): Promise<string> {
    if (entry.source !== 'org') return entry.codeDir ?? entry.dir;
    const [row] = await db<OrgVersionRow[]>`
      SELECT id, kind, slug, version, manifest, files, sha256 FROM marketplace_org_items
      WHERE org_id = ${orgId} AND kind = ${entry.kind} AND slug = ${entry.slug} AND version = ${entry.version}`;
    return row ? materializeOrgVersion(orgId, row) : entry.dir;
  }

  return { installedRows, getRow, settingsFieldsFor, resolvedManifest, itemFile, dirFor };
}

export function createMarketplaceDeps(ctx: ModuleContext) {
  const store = createCatalogStore(ctx);
  const files = createItemFiles(ctx, store);
  return { ctx, db: ctx.db, bus: ctx.bus, log: ctx.log, box: marketplaceSecretBox(ctx.config.sessionSecret), ...store, ...files };
}
