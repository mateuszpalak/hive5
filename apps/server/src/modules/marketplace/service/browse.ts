import { readFile } from 'node:fs/promises';
import { toJsonObject, type Id, type WorkflowGraph } from '@hive/contracts';
import { dependenciesOf, readTextFiles } from '../catalog.ts';
import { toWorkflowGraph, workflowFileSchema } from '../formats.ts';
import { entryFile, itemKey, type CatalogKind } from '../kinds.ts';
import { changelogSince, dependentsOf, resolveRefKind } from '../resolver.ts';
import type { CatalogItemDetail, CatalogItemView, DependencyView, InstallationView } from '../types.ts';
import type { MarketplaceDeps } from './deps.ts';
import { itemView, matchesQuery, view } from './views.ts';

export function createCatalogBrowser(deps: Pick<MarketplaceDeps, 'orgIndex' | 'installedRows' | 'getRow' | 'dirFor' | 'itemFile' | 'resolvedManifest'>) {
  const { orgIndex, installedRows, getRow, dirFor, itemFile, resolvedManifest } = deps;

  return {
    async listAll({ orgId, kind, query }: { orgId: Id; kind?: CatalogKind; query?: string }): Promise<CatalogItemView[]> {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      const byKey = new Map(rows.map((r) => [itemKey(r.kind, r.slug), r]));
      return index
        .latestAll(kind)
        .filter((v) => !query || matchesQuery(v, query))
        .map((v) => itemView(v, index, byKey.get(itemKey(v.kind, v.slug))))
        .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'pl'));
    },

    async getItem({ orgId, kind, slug, version }: { orgId: Id; kind: CatalogKind; slug: string; version?: string }) {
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

    async installer({ orgId, kind, slug }: { orgId: Id; kind: CatalogKind; slug: string }) {
      const row = await getRow(orgId, kind, slug);
      return row ? { installedBy: row.installedBy } : null;
    },

    async listInstalled({ orgId, kind }: { orgId: Id; kind?: CatalogKind }): Promise<InstallationView[]> {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      return rows.filter((r) => !kind || r.kind === kind).map((r) => view(r, index));
    },

    async getInstalledItem({ orgId, kind, slug }: { orgId: Id; kind: CatalogKind; slug: string }) {
      const row = await getRow(orgId, kind, slug);
      if (!row) return null;
      const index = await orgIndex(orgId);
      const entry = index.get(kind, slug, row.version);
      if (!entry) return null;
      const dir = await dirFor(orgId, entry);
      const manifest = await resolvedManifest(entry, dir);
      return { installation: view(row, index), manifest: toJsonObject(manifest), dir };
    },

    async getWorkflowGraph({ orgId, slug, version }: { orgId: Id; slug: string; version?: string }): Promise<WorkflowGraph | null> {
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
}
