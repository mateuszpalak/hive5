import semver from 'semver';
import type { Id, Installation, JsonObject } from '@hive/contracts';
import { HttpError } from '../../../sdk.ts';
import type { CatalogIndex, CatalogVersion } from '../catalog.ts';
import { isCodeKind, KIND_LABEL, type CatalogKind } from '../kinds.ts';
import { isInstallable, ResolveError, type PlanStep } from '../resolver.ts';
import { publicSettings } from '../secrets.ts';
import type { CatalogItemView, InstallationView, PlanStepView } from '../types.ts';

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

export interface OrgVersionRow {
  id: Id;
  kind: CatalogKind;
  slug: string;
  version: string;
  manifest: JsonObject;
  files: Record<string, string>;
  sha256: string;
}

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ł/g, 'l').replace(/Ł/g, 'L').toLowerCase();

export function matchesQuery(v: CatalogVersion, query: string): boolean {
  const terms = norm(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return true;
  const m = v.manifest;
  const hay = norm([m.name, m.slug, m.description, m.category, ...m.tags, KIND_LABEL[m.kind]].join(' '));
  return terms.every((t) => hay.includes(t));
}

export const asInstallation = (view: InstallationView): Installation => view;

export function mapResolveError(err: unknown): never {
  if (err instanceof ResolveError) {
    if (err.code === 'missing') throw new HttpError(409, 'dependency_missing', err.ref);
    if (err.code === 'unavailable') throw new HttpError(409, 'unavailable', err.ref);
    throw new HttpError(409, 'dependency_conflict', err.ref);
  }
  throw err;
}

export function view(row: InstallationRow, index: CatalogIndex): InstallationView {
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

export function itemView(latest: CatalogVersion, index: CatalogIndex, row: InstallationRow | undefined): CatalogItemView {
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
    codeAvailable: isCodeKind(m.kind) ? latest.codeDir !== null || (m.kind === 'app' && m.app.builtin) : null,
  };
}

export function stepView(s: PlanStep): PlanStepView {
  return { kind: s.kind, slug: s.slug, name: s.entry.manifest.name, version: s.version, action: s.action, fromVersion: s.fromVersion, requiredBy: s.requiredBy };
}
