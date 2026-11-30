import semver from 'semver';
import { dependenciesOf, type CatalogIndex, type CatalogVersion } from './catalog.ts';
import { renderServerMessage, sm, type ServerMessage } from '../../sdk.ts';
import { itemKey, type CatalogKind } from './kinds.ts';

export interface InstalledRef {
  version: string;
  explicit: boolean;
}

export type PlanAction = 'install' | 'update' | 'keep';

export interface PlanStep {
  kind: CatalogKind;
  slug: string;
  version: string;
  action: PlanAction;
  fromVersion: string | null;
  /** null for the item the user asked for */
  requiredBy: { kind: CatalogKind; slug: string } | null;
  entry: CatalogVersion;
}

export type ResolveErrorCode = 'missing' | 'conflict' | 'unavailable';

/** PLQ-490: the reason as a message key (`ref`) for the reader's language; `message` is its English text. */
export class ResolveError extends Error {
  override name = 'ResolveError';
  readonly code: ResolveErrorCode;
  readonly ref: ServerMessage;
  constructor(code: ResolveErrorCode, ref: ServerMessage) {
    super(renderServerMessage('en', ref));
    this.code = code;
    this.ref = ref;
  }
}

/** `app` references may point to a provider (e.g. claude). */
export function resolveRefKind(index: CatalogIndex, kind: CatalogKind, slug: string): CatalogKind {
  if (kind === 'app' && !index.has('app', slug) && index.has('provider', slug)) return 'provider';
  return kind;
}

export function isInstallable(v: CatalogVersion): boolean {
  return !(v.manifest.kind === 'provider' && v.manifest.provider.status === 'coming_soon');
}

/**
 * Plan installing (or updating) `root` together with its dependencies, dependencies first.
 * - already installed dependencies that satisfy the range are kept (`keep`);
 * - an installed dependency that is too old is updated to the highest satisfying version;
 * - a dependency would never be downgraded implicitly (→ `conflict`);
 * - dependency cycles are tolerated (each item appears once).
 */
export function planInstall(index: CatalogIndex, installed: ReadonlyMap<string, InstalledRef>, root: { kind: CatalogKind; slug: string; version?: string }): PlanStep[] {
  const steps: PlanStep[] = [];
  const planned = new Map<string, PlanStep>();
  const visiting = new Set<string>();

  const visit = (kind: CatalogKind, slug: string, range: string, requiredBy: PlanStep['requiredBy'], exact?: string) => {
    kind = resolveRefKind(index, kind, slug);
    const key = itemKey(kind, slug);
    const item = { itemKind: kind, slug };
    const by = requiredBy ? { byKind: requiredBy.kind, bySlug: requiredBy.slug } : null;
    const already = planned.get(key);
    if (already) {
      if (!semver.satisfies(already.version, range)) {
        const at = { ...item, version: already.version, range };
        throw new ResolveError('conflict', by ? sm('resolvePlannedConflictBy', { ...at, ...by }) : sm('resolvePlannedConflict', at));
      }
      return;
    }
    if (visiting.has(key)) return;

    const versions = index.versions(kind, slug);
    if (versions.length === 0) throw new ResolveError('missing', by ? sm('resolveNotFoundBy', { ...item, ...by }) : sm('resolveNotFound', item));

    const current = installed.get(key);
    let chosen: CatalogVersion | null;
    if (exact) {
      chosen = versions.find((v) => v.version === exact) ?? null;
      if (!chosen) throw new ResolveError('missing', sm('resolveNoVersion', { ...item, version: exact }));
    } else if (current && semver.satisfies(current.version, range)) {
      chosen = versions.find((v) => v.version === current.version) ?? null;
      if (!chosen) {
        // installed version vanished from the catalog: keep it, nothing to recurse into
        const step: PlanStep = { kind, slug, version: current.version, action: 'keep', fromVersion: current.version, requiredBy, entry: versions[0]! };
        planned.set(key, step);
        steps.push(step);
        return;
      }
    } else {
      const max = semver.maxSatisfying(
        versions.map((v) => v.version),
        range,
      );
      chosen = max ? (versions.find((v) => v.version === max) ?? null) : null;
      if (!chosen) throw new ResolveError('conflict', by ? sm('resolveNoSatisfyingBy', { ...item, range, ...by }) : sm('resolveNoSatisfying', { ...item, range }));
      if (current && by && semver.lt(chosen.version, current.version)) {
        throw new ResolveError('conflict', sm('resolveDowngradeBy', { ...item, version: current.version, range, ...by }));
      }
    }
    if (!isInstallable(chosen)) throw new ResolveError('unavailable', by ? sm('resolveUnavailableBy', { ...item, ...by }) : sm('resolveUnavailable', item));

    visiting.add(key);
    for (const dep of dependenciesOf(chosen)) visit(dep.kind, dep.slug, dep.range, { kind, slug });
    visiting.delete(key);

    const action: PlanAction = !current ? 'install' : current.version === chosen.version ? 'keep' : 'update';
    const step: PlanStep = { kind, slug, version: chosen.version, action, fromVersion: current?.version ?? null, requiredBy, entry: chosen };
    planned.set(key, step);
    steps.push(step);
  };

  visit(root.kind, root.slug, root.version ?? '*', null, root.version);
  return steps;
}

export interface InstalledWithDeps {
  kind: CatalogKind;
  slug: string;
  version: string;
  explicit: boolean;
}

/** Installed items that depend on (kind, slug). */
export function dependentsOf(index: CatalogIndex, installed: readonly InstalledWithDeps[], target: { kind: CatalogKind; slug: string }): InstalledWithDeps[] {
  return installed.filter((i) => {
    if (i.kind === target.kind && i.slug === target.slug) return false;
    const entry = index.get(i.kind, i.slug, i.version);
    if (!entry) return false;
    return dependenciesOf(entry).some((d) => resolveRefKind(index, d.kind, d.slug) === target.kind && d.slug === target.slug);
  });
}

/**
 * Implicitly installed items (explicit = false) that nothing installed depends on any more:
 * removed after an uninstall ("autoremove"). Iterates until stable.
 */
export function orphans(index: CatalogIndex, installed: readonly InstalledWithDeps[]): InstalledWithDeps[] {
  let remaining = [...installed];
  const removed: InstalledWithDeps[] = [];
  for (;;) {
    const next = remaining.filter((i) => !i.explicit && dependentsOf(index, remaining, i).length === 0);
    if (next.length === 0) return removed;
    removed.push(...next);
    remaining = remaining.filter((i) => !next.includes(i));
  }
}

/** Changelog entries newer than `installed` (newest first), from the latest version's manifest. */
export function changelogSince(latest: CatalogVersion, installed: string | null): { version: string; date?: string; notes: string }[] {
  return latest.manifest.changelog
    .filter((c) => !installed || semver.gt(c.version, installed))
    .sort((a, b) => semver.rcompare(a.version, b.version))
    .map((c) => ({ version: c.version, notes: c.notes, ...(c.date ? { date: c.date } : {}) }));
}
