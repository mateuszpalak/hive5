import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import semver from 'semver';
import {
  canInstallMarketplaceItem,
  canManageInstallation,
  roleAtLeast,
  toJsonObject,
  type MarketplaceActor,
  type CatalogItem,
  type Id,
  type Installation,
  type InstalledItem,
  type Json,
  type JsonObject,
  type MarketplaceService,
  type WorkflowGraph,
} from '@hive/contracts';
import type { AppContext, SettingsField, ToolDefinition } from '@hive/plugin-sdk';
import { MANIFEST_FILE } from '@hive/plugin-sdk/node';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, conflict, createPluginKv, forbidden, HttpError, notFound, resolveItemFile, sm } from '../../sdk.ts';
import { CatalogIndex, dependenciesOf, loadCatalog, readTextFiles, type CatalogLoadError, type CatalogVersion } from './catalog.ts';
import { automationFileSchema, toWorkflowGraph, workflowFileSchema } from './formats.ts';
import { parseCatalogManifest, type CatalogManifest } from './channel-template.ts';
import { entryFile, isCodeKind, itemKey, KIND_DIRS, KIND_LABEL, type CatalogKind } from './kinds.ts';
import { changelogSince, dependentsOf, isInstallable, orphans, planInstall, resolveRefKind, ResolveError, type InstalledRef, type PlanStep } from './resolver.ts';
import { createSecretBox, publicSettings, revealSettings } from './secrets.ts';
import type { AppHandle, CatalogItemDetail, CatalogItemView, DependencyView, InstallationView, InstallResult, PlanStepView, UninstallResult } from './types.ts';

/** Row of the `installations` table (camelCase). */
export interface InstallationRow {
  id: Id;
  orgId: Id;
  kind: CatalogKind;
  slug: string;
  version: string;
  source: 'builtin' | 'org';
  sha256: string;
  enabled: boolean;
  settings: JsonObject;
  explicit: boolean;
  installedBy: Id | null;
  installedAt: string;
  updatedAt: string;
}

interface OrgVersionRow {
  id: Id;
  kind: CatalogKind;
  slug: string;
  version: string;
  manifest: JsonObject;
  files: Record<string, string>;
  sha256: string;
}

export type MarketplaceServiceImpl = Omit<MarketplaceService, 'list' | 'install' | 'uninstall' | 'getInstalled' | 'getInstalledItem' | 'update' | 'updateSettings'> & {
  // contract methods (kinds of `MarketplaceKind`; without a kind filter channel templates are left out)
  list(input: { orgId: Id; kind?: CatalogKind; query?: string }): Promise<CatalogItem[]>;
  install(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id }): Promise<Installation>;
  uninstall(input: { orgId: Id; kind: CatalogKind; slug: string; actingUserId: Id }): Promise<void>;
  getInstalled(input: { orgId: Id; kind?: CatalogKind }): Promise<Installation[]>;
  getInstalledItem(input: { orgId: Id; kind: CatalogKind; slug: string }): Promise<(Omit<InstalledItem, 'installation'> & { installation: InstallationView }) | null>;
  /** every kind, including channel templates (REST API) */
  listAll(input: { orgId: Id; kind?: CatalogKind; query?: string }): Promise<CatalogItemView[]>;
  /** builtin catalog (reloaded from disk on demand) */
  catalog(): Promise<{ index: CatalogIndex; errors: CatalogLoadError[]; loadedAt: string }>;
  reloadCatalog(): Promise<{ items: number; errors: CatalogLoadError[] }>;
  /** builtin + the org's published items */
  orgIndex(orgId: Id): Promise<CatalogIndex>;
  /**
   * `actor` (a person through the REST API, D74): refuses a plan that installs or updates a kind
   * the actor's role may not install (providers: admins). Without it the caller is trusted.
   */
  installWithPlan(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor }): Promise<InstallResult>;
  update(input: { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor }): Promise<InstallResult>;
  /** `actor` (D74): only the installer or an admin uninstalls; `force` past dependents is admin only. */
  uninstallDetailed(input: { orgId: Id; kind: CatalogKind; slug: string; actingUserId: Id; force?: boolean; actor?: MarketplaceActor }): Promise<UninstallResult>;
  /** who installed an item (null when it is not installed); `installedBy` is null when that user is gone */
  installer(input: { orgId: Id; kind: CatalogKind; slug: string }): Promise<{ installedBy: Id | null } | null>;
  listInstalled(input: { orgId: Id; kind?: CatalogKind }): Promise<InstallationView[]>;
  setEnabled(input: { orgId: Id; kind: CatalogKind; slug: string; enabled: boolean; actingUserId: Id }): Promise<InstallationView>;
  /** `readerId` (a non-admin, D74): a channel setting must be a channel this person can read */
  updateSettings(input: { orgId: Id; kind: CatalogKind; slug: string; patch: Record<string, Json | undefined>; actingUserId: Id; readerId?: Id }): Promise<InstallationView>;
  testConnection(input: { orgId: Id; slug: string }): Promise<{ ok: boolean; message: string }>;
  settingsFields(input: { orgId: Id; kind: CatalogKind; slug: string }): Promise<SettingsField[]>;
  /** directory where a published org item version is materialized */
  orgItemDir(orgId: Id, kind: CatalogKind, slug: string, version: string): string;
  materializeOrgVersion(orgId: Id, row: OrgVersionRow): Promise<string>;
};

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

export function matchesQuery(v: CatalogVersion, query: string): boolean {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const m = v.manifest;
  const hay = norm([m.name, m.slug, m.description, m.category, ...m.tags, KIND_LABEL[m.kind]].join(' '));
  return terms.every((t) => hay.includes(t));
}

/** Installation as the shared contract types it (`MarketplaceKind` includes `channel-template`). */
export const asInstallation = (view: InstallationView): Installation => view;

function mapResolveError(err: unknown): never {
  if (err instanceof ResolveError) {
    if (err.code === 'missing') throw new HttpError(409, 'dependency_missing', err.ref);
    if (err.code === 'unavailable') throw new HttpError(409, 'unavailable', err.ref);
    throw new HttpError(409, 'dependency_conflict', err.ref);
  }
  throw err;
}

export function createMarketplaceService(ctx: ModuleContext): MarketplaceServiceImpl {
  const { db, bus, log } = ctx;
  const box = createSecretBox(ctx.config.sessionSecret);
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

  function orgItemDir(orgId: Id, kind: CatalogKind, slug: string, version: string): string {
    return join(ctx.dataDir, 'orgs', orgId, KIND_DIRS[kind], slug, version);
  }

  async function materializeOrgVersion(orgId: Id, row: OrgVersionRow): Promise<string> {
    const dir = orgItemDir(orgId, row.kind, row.slug, row.version);
    if (existsSync(join(dir, MANIFEST_FILE))) return dir;
    const tmp = `${dir}.tmp-${process.pid}-${Date.now()}`;
    await rm(tmp, { recursive: true, force: true });
    for (const [path, content] of Object.entries(row.files)) {
      if (path.includes('..') || path.startsWith('/')) continue;
      const full = join(tmp, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, content);
    }
    await mkdir(tmp, { recursive: true });
    await writeFile(join(tmp, MANIFEST_FILE), `${JSON.stringify({ ...row.manifest, sha256: row.sha256 }, null, 2)}\n`);
    await mkdir(dirname(dir), { recursive: true });
    try {
      await rename(tmp, dir);
    } catch (err) {
      await rm(tmp, { recursive: true, force: true });
      if (!existsSync(join(dir, MANIFEST_FILE))) throw err;
    }
    return dir;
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
    // builtin wins for a (kind, slug) that exists in both (org slugs are checked on create)
    return index.with(own.filter((v) => !index.has(v.kind, v.slug)));
  }

  async function installedRows(orgId: Id, q: Queryable = db): Promise<InstallationRow[]> {
    return q<InstallationRow[]>`SELECT * FROM installations WHERE org_id = ${orgId} ORDER BY kind, slug`;
  }

  function view(row: InstallationRow, index: CatalogIndex): InstallationView {
    const latest = index.latest(row.kind, row.slug);
    const current = index.get(row.kind, row.slug, row.version) ?? latest;
    const { settings, secretsSet } = publicSettings(row.settings);
    return {
      id: row.id,
      orgId: row.orgId,
      kind: row.kind,
      slug: row.slug,
      version: row.version,
      enabled: row.enabled,
      settings,
      installedBy: row.installedBy ?? '',
      installedAt: row.installedAt,
      updatedAt: row.updatedAt,
      source: row.source,
      sha256: row.sha256,
      explicit: row.explicit,
      secretsSet,
      name: current?.manifest.name ?? row.slug,
      icon: current?.manifest.icon ?? null,
      latestVersion: latest?.version ?? null,
      updateAvailable: Boolean(latest && semver.gt(latest.version, row.version)),
    };
  }

  function itemView(latest: CatalogVersion, index: CatalogIndex, row: InstallationRow | undefined): CatalogItemView {
    const m = latest.manifest;
    const installed = row ? view(row, index) : null;
    return {
      kind: m.kind,
      slug: m.slug,
      name: m.name,
      description: m.description,
      author: m.author,
      icon: m.icon,
      category: m.category,
      tags: m.tags,
      latestVersion: latest.version,
      versions: index.versions(m.kind, m.slug).map((v) => v.version),
      source: latest.source,
      installed,
      updateAvailable: installed?.updateAvailable ?? false,
      installable: isInstallable(latest),
      // PLQ-637: a built-in app (no plugin code) is served by the server itself
      codeAvailable: isCodeKind(m.kind) ? latest.codeDir !== null || (m.kind === 'app' && m.app.builtin) : null,
    };
  }

  function stepView(s: PlanStep): PlanStepView {
    return { kind: s.kind, slug: s.slug, name: s.entry.manifest.name, version: s.version, action: s.action, fromVersion: s.fromVersion, requiredBy: s.requiredBy };
  }

  async function lockOrg(tx: Queryable, orgId: Id) {
    await tx`SELECT pg_advisory_xact_lock(hashtext(${`marketplace:${orgId}`}))`;
  }

  function installedMap(rows: InstallationRow[]): Map<string, InstalledRef> {
    return new Map(rows.map((r) => [itemKey(r.kind, r.slug), { version: r.version, explicit: r.explicit }]));
  }

  type Change = { type: 'installed'; row: InstallationRow } | { type: 'updated'; row: InstallationRow; fromVersion: string };

  /**
   * D74: a person installs or updates only the items their role allows, dependencies included
   * (providers and admin-only items such as Tailscale: admins, PLQ-637).
   */
  function assertPlanAllowed(steps: PlanStep[], actor: MarketplaceActor | undefined) {
    if (!actor) return;
    const refused = steps.find((s) => s.action !== 'keep' && !canInstallMarketplaceItem(actor.role, s));
    if (!refused) return;
    throw forbidden(refused.kind === 'provider' ? sm('onlyAdminInstallProvider') : sm('onlyAdminInstallItem', { name: refused.entry.manifest.name }));
  }

  async function applyPlan(tx: Queryable, orgId: Id, steps: PlanStep[], actingUserId: Id): Promise<{ changes: Change[]; root: InstallationRow }> {
    const changes: Change[] = [];
    let root: InstallationRow | null = null;
    for (const s of steps) {
      const isRoot = s.requiredBy === null;
      let row: InstallationRow | undefined;
      if (s.action === 'install') {
        [row] = await tx<InstallationRow[]>`
          INSERT INTO installations (org_id, kind, slug, version, source, sha256, explicit, installed_by)
          VALUES (${orgId}, ${s.kind}, ${s.slug}, ${s.version}, ${s.entry.source}, ${s.entry.sha256}, ${isRoot}, ${actingUserId})
          RETURNING *`;
        changes.push({ type: 'installed', row: row! });
      } else if (s.action === 'update') {
        [row] = await tx<InstallationRow[]>`
          UPDATE installations SET version = ${s.version}, source = ${s.entry.source}, sha256 = ${s.entry.sha256},
                 explicit = explicit OR ${isRoot}
          WHERE org_id = ${orgId} AND kind = ${s.kind} AND slug = ${s.slug} RETURNING *`;
        changes.push({ type: 'updated', row: row!, fromVersion: s.fromVersion ?? s.version });
      } else if (isRoot) {
        [row] = await tx<InstallationRow[]>`
          UPDATE installations SET explicit = true WHERE org_id = ${orgId} AND kind = ${s.kind} AND slug = ${s.slug} RETURNING *`;
      }
      if (isRoot) root = row ?? null;
    }
    if (!root) throw new Error('install plan without root');
    return { changes, root };
  }

  async function activateCode(kind: CatalogKind, slug: string, version: string) {
    if (!isCodeKind(kind)) return;
    const { index } = await catalog();
    if (!index.get(kind, slug, version)?.codeDir) return;
    try {
      await ctx.plugins.activate(slug, version);
    } catch (err) {
      log.warn({ err, slug, version }, 'plugin activation failed');
    }
  }

  async function afterChanges(orgId: Id, changes: Change[], index: CatalogIndex, actingUserId: Id) {
    for (const c of changes) {
      await activateCode(c.row.kind, c.row.slug, c.row.version);
      const installation = view(c.row, index);
      if (c.type === 'installed') {
        await bus.emit('marketplace.installed', { installation: asInstallation(installation) }, { audience: { org: orgId } });
        await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: 'marketplace.install', target: itemKey(c.row.kind, c.row.slug), data: { version: c.row.version } });
      } else {
        await bus.emit('marketplace.updated', { installation: asInstallation(installation), fromVersion: c.fromVersion }, { audience: { org: orgId } });
        await ctx.audit({
          orgId,
          actor: { kind: 'user', id: actingUserId },
          action: 'marketplace.update',
          target: itemKey(c.row.kind, c.row.slug),
          data: { from: c.fromVersion, to: c.row.version },
        });
      }
    }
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
      } catch {
        /* fall through */
      }
    }
    if (entry && entry.manifest.kind === 'automation') {
      // automation.json `settings` (project / channel pickers, strings …) filled in after installing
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

  /** A manifest-named file inside the item dir (PLQ-521); null when missing or refused (refusals are logged). */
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

  async function appHandle(orgId: Id, slug: string): Promise<AppHandle> {
    const row = await getRow(orgId, 'app', slug);
    if (!row) throw notFound(sm('appNotInstalled', { slug }));
    if (!row.enabled) throw new HttpError(409, 'disabled', sm('appTurnedOff', { slug }));
    const index = await orgIndex(orgId);
    if (!index.get('app', slug, row.version)?.codeDir) throw new HttpError(503, 'plugin_unavailable', sm('codeAppNotAvailableServer', { slug, version: row.version }));
    const plugin = await ctx.plugins.getApp(slug, row.version);
    const raw = revealSettings(box, row.settings, (key, err) => log.warn({ err, slug, key }, 'cannot decrypt setting'));
    const parsed = plugin.settingsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(409, 'settings_invalid', sm('completeAppSettings', { name: plugin.name, fields: parsed.error.issues.map((i) => i.path.join('.') || i.message).join(', ') }));
    }
    const pluginLog = log.child({ app: slug, orgId });
    const context: AppContext = {
      orgId,
      settings: parsed.data as JsonObject,
      log: pluginLog,
      kv: createPluginKv(db, slug, orgId),
      fetch: globalThis.fetch.bind(globalThis),
      emit: async (event, payload) => {
        await bus.emit('integration.event', { orgId, app: slug, event, payload });
        const automations = ctx.services.optional('automations');
        if (automations) await automations.emitTrigger({ orgId, kind: 'webhook', source: slug, event, payload });
      },
    };
    return { plugin, context, installation: view(row, index) };
  }

  const service: MarketplaceServiceImpl = {
    catalog,
    orgIndex: (orgId) => orgIndex(orgId),
    orgItemDir,
    materializeOrgVersion,

    async reloadCatalog() {
      builtin = null;
      const c = await catalog();
      await ctx.plugins.scan().catch((err: unknown) => log.warn({ err }, 'plugin rescan failed'));
      return { items: c.index.latestAll().length, errors: c.errors };
    },

    async list({ orgId, kind, query }) {
      const items = await service.listAll({ orgId, ...(kind ? { kind } : {}), ...(query ? { query } : {}) });
      return items;
    },

    async listAll({ orgId, kind, query }) {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      const byKey = new Map(rows.map((r) => [itemKey(r.kind, r.slug), r]));
      return index
        .latestAll(kind)
        .filter((v) => !query || matchesQuery(v, query))
        .map((v) => itemView(v, index, byKey.get(itemKey(v.kind, v.slug))))
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'pl'));
    },

    async getItem({ orgId, kind, slug, version }) {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      const latest = index.latest(kind, slug);
      if (!latest) return null;
      const entry = version ? index.get(kind, slug, version) : latest;
      if (!entry) return null;
      const row = rows.find((r) => r.kind === kind && r.slug === slug);
      const dir = await dirFor(orgId, entry);
      const files = await readTextFiles(dir);
      const entryName = entryFile(entry.manifest);
      const content = files.find((f) => f.path === entryName)?.content ?? null;
      const installedByKey = new Map(rows.map((r) => [itemKey(r.kind, r.slug), r]));
      const dependencies: DependencyView[] = dependenciesOf(entry).map((d) => {
        const depKind = resolveRefKind(index, d.kind, d.slug);
        const depLatest = index.latest(depKind, d.slug);
        return {
          kind: depKind,
          slug: d.slug,
          range: d.range,
          name: depLatest?.manifest.name ?? null,
          installedVersion: installedByKey.get(itemKey(depKind, d.slug))?.version ?? null,
          available: depLatest !== null,
        };
      });
      const dependents = dependentsOf(index, rows, { kind, slug }).map((d) => ({ kind: d.kind, slug: d.slug, version: d.version }));
      return {
        ...itemView(latest, index, row),
        version: entry.version,
        manifest: await resolvedManifest(entry, dir),
        sha256: entry.sha256,
        entry: entryName,
        content,
        files,
        dependencies,
        dependents,
        changelog: changelogSince(latest, null),
        changelogSinceInstalled: row ? changelogSince(latest, row.version) : [],
        orgItemId: entry.orgItemId ?? null,
      } satisfies CatalogItemDetail;
    },

    async planInstall({ orgId, kind, slug, version }) {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      if (!index.has(kind, slug)) throw notFound(sm('catalogItemNotFound', { itemKind: kind, slug }));
      try {
        return planInstall(index, installedMap(rows), { kind, slug, ...(version ? { version } : {}) }).map(stepView);
      } catch (err) {
        return mapResolveError(err);
      }
    },

    async installWithPlan({ orgId, kind, slug, version, actingUserId, actor }) {
      const result = await db.begin(async (tx) => {
        await lockOrg(tx, orgId);
        const index = await orgIndex(orgId, tx);
        if (!index.has(kind, slug)) throw notFound(sm('catalogItemNotFound', { itemKind: kind, slug }));
        const rows = await installedRows(orgId, tx);
        let steps: PlanStep[];
        try {
          steps = planInstall(index, installedMap(rows), { kind, slug, ...(version ? { version } : {}) });
        } catch (err) {
          return mapResolveError(err);
        }
        assertPlanAllowed(steps, actor);
        const applied = await applyPlan(tx, orgId, steps, actingUserId);
        return { ...applied, steps, index };
      });
      await afterChanges(orgId, result.changes, result.index, actingUserId);
      return { installation: view(result.root, result.index), steps: result.steps.map(stepView) };
    },

    async install(input) {
      return asInstallation((await service.installWithPlan(input)).installation);
    },

    async update({ orgId, kind, slug, version, actingUserId, actor }) {
      const result = await db.begin(async (tx) => {
        await lockOrg(tx, orgId);
        const index = await orgIndex(orgId, tx);
        const rows = await installedRows(orgId, tx);
        const row = rows.find((r) => r.kind === kind && r.slug === slug);
        if (!row) throw notFound(sm('catalogItemNotInstalled', { itemKind: kind, slug }));
        const target = version ?? index.latest(kind, slug)?.version;
        if (!target || !index.get(kind, slug, target)) throw notFound(sm('noVersionOf', { version: version ?? '', slug }));
        let steps: PlanStep[];
        try {
          steps = planInstall(index, installedMap(rows), { kind, slug, version: target });
        } catch (err) {
          return mapResolveError(err);
        }
        assertPlanAllowed(steps, actor);
        const applied = await applyPlan(tx, orgId, steps, actingUserId);
        return { ...applied, steps, index };
      });
      await afterChanges(orgId, result.changes, result.index, actingUserId);
      return { installation: view(result.root, result.index), steps: result.steps.map(stepView) };
    },

    async uninstallDetailed({ orgId, kind, slug, actingUserId, force, actor }) {
      const result = await db.begin(async (tx) => {
        await lockOrg(tx, orgId);
        const index = await orgIndex(orgId, tx);
        const rows = await installedRows(orgId, tx);
        const target = rows.find((r) => r.kind === kind && r.slug === slug);
        if (!target) throw notFound(sm('catalogItemNotInstalled', { itemKind: kind, slug }));
        if (actor && !canManageInstallation(actor, target)) throw forbidden(sm('onlyInstallerOrAdminManageInstallation'));
        const dependents = dependentsOf(index, rows, target);
        if (dependents.length && force && actor && !roleAtLeast(actor.role, 'admin')) throw forbidden(sm('onlyAdminForceUninstall'));
        if (dependents.length && !force) {
          // PLQ-490: the names only (a list of several kinds cannot carry translated kind labels)
          throw conflict(sm('catalogItemUsedBy', { items: dependents.map((d) => `"${index.latest(d.kind, d.slug)?.manifest.name ?? d.slug}"`).join(', ') }), {
            dependents: dependents.map((d) => ({ kind: d.kind, slug: d.slug, version: d.version })),
          });
        }
        const remaining = rows.filter((r) => r !== target);
        const orphaned = orphans(index, remaining) as InstallationRow[];
        const removed = [target, ...orphaned];
        for (const r of removed) await tx`DELETE FROM installations WHERE id = ${r.id}`;
        return removed;
      });
      for (const r of result) {
        if (isCodeKind(r.kind)) {
          const [{ count } = { count: 0 }] = await db<{ count: number }[]>`SELECT count(*)::int AS count FROM installations WHERE kind = ${r.kind} AND slug = ${r.slug}`;
          if (count === 0) await ctx.plugins.deactivate(r.slug).catch((err: unknown) => log.warn({ err, slug: r.slug }, 'plugin deactivate failed'));
        }
        await bus.emit('marketplace.uninstalled', { orgId, kind: r.kind as Installation['kind'], slug: r.slug }, { audience: { org: orgId } });
        await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: 'marketplace.uninstall', target: itemKey(r.kind, r.slug), data: { version: r.version } });
      }
      return { removed: result.map((r) => ({ kind: r.kind, slug: r.slug, version: r.version })) };
    },

    async installer({ orgId, kind, slug }) {
      const row = await getRow(orgId, kind, slug);
      return row ? { installedBy: row.installedBy } : null;
    },

    async uninstall(input) {
      await service.uninstallDetailed(input);
    },

    async getInstalled({ orgId, kind }) {
      const list = await service.listInstalled({ orgId, ...(kind ? { kind } : {}) });
      return list.map(asInstallation);
    },

    async listInstalled({ orgId, kind }) {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      return rows.filter((r) => !kind || r.kind === kind).map((r) => view(r, index));
    },

    async listUpdates({ orgId }) {
      return (await service.listInstalled({ orgId })).filter((i) => i.updateAvailable);
    },

    async getInstalledItem({ orgId, kind, slug }) {
      const row = await getRow(orgId, kind, slug);
      if (!row) return null;
      const index = await orgIndex(orgId);
      const entry = index.get(kind, slug, row.version);
      if (!entry) return null;
      const dir = await dirFor(orgId, entry);
      const manifest = await resolvedManifest(entry, dir);
      return { installation: view(row, index), manifest: toJsonObject(manifest), dir };
    },

    async setEnabled({ orgId, kind, slug, enabled, actingUserId }) {
      const [row] = await db<InstallationRow[]>`
        UPDATE installations SET enabled = ${enabled} WHERE org_id = ${orgId} AND kind = ${kind} AND slug = ${slug} RETURNING *`;
      if (!row) throw notFound(sm('itemNotInstalled', { slug }));
      const index = await orgIndex(orgId);
      const installation = view(row, index);
      await bus.emit('marketplace.settings.updated', { installation: asInstallation(installation) }, { audience: { org: orgId } });
      await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: enabled ? 'marketplace.enable' : 'marketplace.disable', target: itemKey(kind, slug) });
      return installation;
    },

    async settingsFields({ orgId, kind, slug }) {
      const row = await getRow(orgId, kind, slug);
      return settingsFieldsFor(orgId, kind, slug, row?.version);
    },

    async updateSettings({ orgId, kind, slug, patch, actingUserId, readerId }) {
      const row = await getRow(orgId, kind, slug);
      if (!row) throw notFound(sm('itemNotInstalled', { slug }));
      const fields = await settingsFieldsFor(orgId, kind, slug, row.version);
      const byKey = new Map(fields.map((f) => [f.key, f]));
      const next: JsonObject = { ...row.settings };
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) continue;
        const field = byKey.get(key);
        if (!field) throw badRequest(sm('unknownSetting', { key }));
        if (value === null || value === '') {
          delete next[key];
          continue;
        }
        switch (field.type) {
          case 'secret':
            if (typeof value !== 'string') throw badRequest(sm('expectedText', { label: field.label }));
            next[key] = box.encrypt(value);
            break;
          case 'number': {
            const n = typeof value === 'number' ? value : Number(value);
            if (!Number.isFinite(n)) throw badRequest(sm('expectedNumber', { label: field.label }));
            next[key] = n;
            break;
          }
          case 'boolean':
            if (typeof value !== 'boolean') throw badRequest(sm('expectedYesNoValue', { label: field.label }));
            next[key] = value;
            break;
          case 'select':
            if (typeof value !== 'string' || (field.options && !field.options.some((o) => o.value === value))) throw badRequest(sm('valueNotAllowed', { label: field.label }));
            next[key] = value;
            break;
          case 'url':
            if (typeof value !== 'string' || !URL.canParse(value)) throw badRequest(sm('invalidUrl', { label: field.label }));
            next[key] = value;
            break;
          case 'string':
            if (typeof value !== 'string') throw badRequest(sm('expectedText', { label: field.label }));
            next[key] = value;
            break;
          case 'project': {
            const project = typeof value === 'string' ? await ctx.identity.getProject(value).catch(() => null) : null;
            if (!project || project.orgId !== orgId) throw badRequest(sm('chooseProjectOrganization', { label: field.label }));
            next[key] = value;
            break;
          }
          case 'channel': {
            const chat = ctx.services.optional('chat');
            const channel = chat && typeof value === 'string' ? await chat.getChannel(value).catch(() => null) : null;
            if (!channel || channel.orgId !== orgId || channel.kind === 'dm' || channel.kind === 'group_dm') throw badRequest(sm('chooseChannelOrganization', { label: field.label }));
            // D74: a member who configures their own automation picks only channels they can read
            if (readerId && !(await chat!.canRead(readerId, channel.id))) throw badRequest(sm('channelNotReadable', { label: field.label }));
            next[key] = value;
            break;
          }
        }
      }
      const [updated] = await db<InstallationRow[]>`UPDATE installations SET settings = ${db.json(next)} WHERE id = ${row.id} RETURNING *`;
      const installation = view(updated!, await orgIndex(orgId));
      await bus.emit('marketplace.settings.updated', { installation: asInstallation(installation) }, { audience: { org: orgId } });
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: actingUserId },
        action: 'marketplace.settings',
        target: itemKey(kind, slug),
        data: { keys: Object.keys(patch) },
      });
      return installation;
    },

    async getAppSettings({ orgId, slug }) {
      const row = (await getRow(orgId, 'app', slug)) ?? (await getRow(orgId, 'provider', slug));
      if (!row) return null;
      return revealSettings(box, row.settings, (key, err) => log.warn({ err, slug, key }, 'cannot decrypt setting'));
    },

    getAppContext: ({ orgId, slug }) => appHandle(orgId, slug),

    async getAppTools({ orgId, slug }) {
      try {
        const { plugin, context } = await appHandle(orgId, slug);
        return (plugin.tools?.(context) ?? []) as ToolDefinition[];
      } catch (err) {
        log.debug({ err, slug }, 'app tools unavailable');
        return [];
      }
    },

    async runAppAction({ orgId, action, input }) {
      const slug = action.split('.')[0] ?? '';
      const { plugin, context } = await appHandle(orgId, slug);
      const def = plugin.actions?.[action];
      if (!def) throw notFound(sm('appNoAction', { slug, action }));
      return def.run(context, def.inputSchema.parse(input));
    },

    async testConnection({ orgId, slug }) {
      try {
        const { plugin, context } = await appHandle(orgId, slug);
        if (!plugin.testConnection) return { ok: true, message: 'The app has no connection test' };
        return await plugin.testConnection(context);
      } catch (err) {
        return { ok: false, message: (err as Error).message };
      }
    },

    async getWorkflowGraph({ orgId, slug, version }): Promise<WorkflowGraph | null> {
      const index = await orgIndex(orgId);
      const row = await getRow(orgId, 'workflow', slug);
      const entry = index.get('workflow', slug, version ?? row?.version ?? index.latest('workflow', slug)?.version ?? '');
      if (!entry || entry.manifest.kind !== 'workflow') return null;
      const dir = await dirFor(orgId, entry);
      const file = await itemFile(dir, entry.manifest.workflow.entry, entry);
      if (!file) return null;
      return toWorkflowGraph(workflowFileSchema.parse(JSON.parse(await readFile(file, 'utf8'))));
    },
  };
  return service;
}
