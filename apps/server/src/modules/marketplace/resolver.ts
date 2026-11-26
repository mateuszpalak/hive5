import semver from 'semver';
import type { MarketplaceKind } from '@hive/contracts';
import { dependenciesOf, type CatalogIndex, type CatalogVersion } from './catalog.ts';
import { itemKey, KIND_LABEL } from './kinds.ts';

export interface InstalledRef {
  version: string;
  explicit: boolean;
}

export type PlanAction = 'install' | 'update' | 'keep';

export interface PlanStep {
  kind: MarketplaceKind;
  slug: string;
  version: string;
  action: PlanAction;
  fromVersion: string | null;
  /** null for the item the user asked for */
  requiredBy: { kind: MarketplaceKind; slug: string } | null;
  entry: CatalogVersion;
}

export type ResolveErrorCode = 'missing' | 'conflict' | 'unavailable';

export class ResolveError extends Error {
  override name = 'ResolveError';
  readonly code: ResolveErrorCode;
  constructor(code: ResolveErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const label = (kind: MarketplaceKind, slug: string) => `${KIND_LABEL[kind]} „${slug}”`;

/** `app` references may point to a provider (e.g. claude). */
export function resolveRefKind(index: CatalogIndex, kind: MarketplaceKind, slug: string): MarketplaceKind {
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
export function planInstall(
  index: CatalogIndex,
  installed: ReadonlyMap<string, InstalledRef>,
  root: { kind: MarketplaceKind; slug: string; version?: string },
): PlanStep[] {
  const steps: PlanStep[] = [];
  const planned = new Map<string, PlanStep>();
  const visiting = new Set<string>();

  const visit = (kind: MarketplaceKind, slug: string, range: string, requiredBy: PlanStep['requiredBy'], exact?: string) => {
    kind = resolveRefKind(index, kind, slug);
    const key = itemKey(kind, slug);
    const who = requiredBy ? ` (wymagany przez ${label(requiredBy.kind, requiredBy.slug)})` : '';
    const already = planned.get(key);
    if (already) {
      if (!semver.satisfies(already.version, range)) {
        throw new ResolveError('conflict', `Konflikt wersji: ${label(kind, slug)} jest planowany w wersji ${already.version}, a wymagany jest zakres ${range}${who}`);
      }
      return;
    }
    if (visiting.has(key)) return;

    const versions = index.versions(kind, slug);
    if (versions.length === 0) throw new ResolveError('missing', `Nie znaleziono: ${label(kind, slug)} w katalogu${who}`);

    const current = installed.get(key);
    let chosen: CatalogVersion | null;
    if (exact) {
      chosen = versions.find((v) => v.version === exact) ?? null;
      if (!chosen) throw new ResolveError('missing', `Brak wersji ${exact} dla ${label(kind, slug)}`);
    } else if (current && semver.satisfies(current.version, range)) {
      chosen = versions.find((v) => v.version === current.version) ?? null;
      if (!chosen) {
        // installed version vanished from the catalog — keep it, nothing to recurse into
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
      if (!chosen) throw new ResolveError('conflict', `Żadna wersja ${label(kind, slug)} nie spełnia zakresu ${range}${who}`);
      if (current && requiredBy && semver.lt(chosen.version, current.version)) {
        throw new ResolveError(
          'conflict',
          `Konflikt wersji: zainstalowany jest ${label(kind, slug)} ${current.version}, a wymagany zakres ${range}${who} oznaczałby powrót do starszej wersji`,
        );
      }
    }
    if (!isInstallable(chosen)) throw new ResolveError('unavailable', `${label(kind, slug)} nie jest jeszcze dostępny (wkrótce)${who}`);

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
  kind: MarketplaceKind;
  slug: string;
  version: string;
  explicit: boolean;
}

/** Installed items that depend on (kind, slug). */
export function dependentsOf(
  index: CatalogIndex,
  installed: readonly InstalledWithDeps[],
  target: { kind: MarketplaceKind; slug: string },
): InstalledWithDeps[] {
  return installed.filter((i) => {
    if (i.kind === target.kind && i.slug === target.slug) return false;
    const entry = index.get(i.kind, i.slug, i.version);
    if (!entry) return false;
    return dependenciesOf(entry).some((d) => resolveRefKind(index, d.kind, d.slug) === target.kind && d.slug === target.slug);
  });
}

/**
 * Implicitly installed items (explicit = false) that nothing installed depends on any more —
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
