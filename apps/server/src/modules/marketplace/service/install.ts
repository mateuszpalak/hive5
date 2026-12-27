import { canInstallMarketplaceItem, canManageInstallation, canUpdateInstallation, isPermanentItem, roleAtLeast, type Id, type Installation, type MarketplaceActor } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { conflict, forbidden, notFound, sm } from '../../../sdk.ts';
import type { CatalogIndex } from '../catalog.ts';
import { isCodeKind, itemKey, type CatalogKind } from '../kinds.ts';
import { dependentsOf, orphans, planInstall, type InstalledRef, type PlanStep } from '../resolver.ts';
import type { InstallResult, UninstallResult } from '../types.ts';
import type { MarketplaceDeps } from './deps.ts';
import { asInstallation, mapResolveError, stepView, view, type InstallationRow } from './views.ts';

type Change = { type: 'installed'; row: InstallationRow } | { type: 'updated'; row: InstallationRow; fromVersion: string };

type InstallInput = { orgId: Id; kind: CatalogKind; slug: string; version?: string; actingUserId: Id; actor?: MarketplaceActor };

async function lockOrg(tx: Queryable, orgId: Id) {
  await tx`SELECT pg_advisory_xact_lock(hashtext(${`marketplace:${orgId}`}))`;
}

function installedMap(rows: InstallationRow[]): Map<string, InstalledRef> {
  return new Map(rows.map((r) => [itemKey(r.kind, r.slug), { version: r.version, explicit: r.explicit }]));
}

function assertPlanAllowed(steps: PlanStep[], installed: InstallationRow[], actor: MarketplaceActor | undefined) {
  if (!actor) return;
  for (const step of steps) {
    if (step.action === 'keep') continue;
    const name = step.entry.manifest.name;
    if (!canInstallMarketplaceItem(actor.role, step)) throw forbidden(step.kind === 'provider' ? sm('onlyAdminInstallProvider') : sm('onlyAdminInstallItem', { name }));
    const row = installed.find((r) => r.kind === step.kind && r.slug === step.slug);
    if (row && !canUpdateInstallation(actor, row)) throw forbidden(sm('onlyInstallerOrAdminUpdate', { name }));
  }
}

function withRulesKeptFromMembers(rows: InstallationRow[], actor: MarketplaceActor | undefined): InstallationRow[] {
  if (!actor || roleAtLeast(actor.role, 'admin')) return rows;
  return rows.map((r) => (r.kind === 'guideline' ? { ...r, explicit: true } : r));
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

function createChangeEffects(deps: Pick<MarketplaceDeps, 'ctx' | 'bus' | 'log' | 'catalog'>) {
  const { ctx, bus, log, catalog } = deps;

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
        await bus.emit('marketplace.updated', { installation: asInstallation(installation), fromVersion: c.fromVersion, updatedBy: actingUserId }, { audience: { org: orgId } });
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

  return { afterChanges };
}

export function createInstaller(deps: Pick<MarketplaceDeps, 'ctx' | 'db' | 'bus' | 'log' | 'catalog' | 'orgIndex' | 'installedRows'>) {
  const { db, orgIndex, installedRows } = deps;
  const { afterChanges } = createChangeEffects(deps);

  return {
    async planInstall({ orgId, kind, slug, version }: { orgId: Id; kind: CatalogKind; slug: string; version?: string }) {
      const [index, rows] = await Promise.all([orgIndex(orgId), installedRows(orgId)]);
      if (!index.has(kind, slug)) throw notFound(sm('catalogItemNotFound', { itemKind: kind, slug }));
      try {
        return planInstall(index, installedMap(rows), { kind, slug, ...(version ? { version } : {}) }).map(stepView);
      } catch (err) {
        return mapResolveError(err);
      }
    },

    async installWithPlan({ orgId, kind, slug, version, actingUserId, actor }: InstallInput): Promise<InstallResult> {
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
        assertPlanAllowed(steps, rows, actor);
        const applied = await applyPlan(tx, orgId, steps, actingUserId);
        return { ...applied, steps, index };
      });
      await afterChanges(orgId, result.changes, result.index, actingUserId);
      return { installation: view(result.root, result.index), steps: result.steps.map(stepView) };
    },

    async update({ orgId, kind, slug, version, actingUserId, actor }: InstallInput): Promise<InstallResult> {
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
        assertPlanAllowed(steps, rows, actor);
        const applied = await applyPlan(tx, orgId, steps, actingUserId);
        return { ...applied, steps, index };
      });
      await afterChanges(orgId, result.changes, result.index, actingUserId);
      return { installation: view(result.root, result.index), steps: result.steps.map(stepView) };
    },
  };
}

export function createUninstaller(deps: Pick<MarketplaceDeps, 'ctx' | 'db' | 'bus' | 'log' | 'orgIndex' | 'installedRows'>) {
  const { ctx, db, bus, log, orgIndex, installedRows } = deps;

  return {
    async uninstallDetailed({
      orgId,
      kind,
      slug,
      actingUserId,
      force,
      actor,
    }: {
      orgId: Id;
      kind: CatalogKind;
      slug: string;
      actingUserId: Id;
      force?: boolean;
      actor?: MarketplaceActor;
    }): Promise<UninstallResult> {
      const result = await db.begin(async (tx) => {
        await lockOrg(tx, orgId);
        const index = await orgIndex(orgId, tx);
        const rows = await installedRows(orgId, tx);
        const target = rows.find((r) => r.kind === kind && r.slug === slug);
        if (!target) throw notFound(sm('catalogItemNotInstalled', { itemKind: kind, slug }));
        if (isPermanentItem(target)) throw conflict(sm('permanentItemStays'));
        if (actor && !canManageInstallation(actor, target)) throw forbidden(sm(target.kind === 'guideline' ? 'onlyAdminManageGuidelines' : 'onlyInstallerOrAdminManageInstallation'));
        const dependents = dependentsOf(index, rows, target);
        if (dependents.length && force && actor && !roleAtLeast(actor.role, 'admin')) throw forbidden(sm('onlyAdminForceUninstall'));
        if (dependents.length && !force) {
          throw conflict(sm('catalogItemUsedBy', { items: dependents.map((d) => `"${index.latest(d.kind, d.slug)?.manifest.name ?? d.slug}"`).join(', ') }), {
            dependents: dependents.map((d) => ({ kind: d.kind, slug: d.slug, version: d.version })),
          });
        }
        const remaining = rows.filter((r) => r !== target);
        const orphaned = orphans(index, withRulesKeptFromMembers(remaining, actor)) as InstallationRow[];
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
  };
}
