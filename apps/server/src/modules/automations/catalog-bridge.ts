import { isDeepStrictEqual } from 'node:util';
import { roleAtLeast, type Id, type Installation } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { fromCatalogFile, readInstalledAutomation } from './catalog-file.ts';
import { askOwnerToTurnOn } from './owner-consent.ts';
import type { AutomationsRepo } from './repo.ts';
import { automationInputSchema } from './schemas.ts';
import { normalizeTrigger, type AutomationsCore } from './service.ts';
import type { AutomationDef, AutomationInput } from './types.ts';

const asStored = (value: unknown): unknown => JSON.parse(JSON.stringify(value));

function changesWhatRuns(existing: AutomationDef, next: Pick<AutomationInput, 'projectId' | 'trigger' | 'actions'>): boolean {
  const before = [existing.projectId ?? null, existing.trigger, existing.actions];
  const after = [next.projectId ?? null, normalizeTrigger(next.trigger), next.actions];
  return !isDeepStrictEqual(asStored(before), asStored(after));
}

export class CatalogBridge {
  readonly #ctx: ModuleContext;
  readonly #repo: AutomationsRepo;
  readonly #service: AutomationsCore;

  constructor(ctx: ModuleContext, repo: AutomationsRepo, service: AutomationsCore) {
    this.#ctx = ctx;
    this.#repo = repo;
    this.#service = service;
  }

  async onEvent(type: string, payload: unknown): Promise<void> {
    if (type === 'marketplace.installed' || type === 'marketplace.updated' || type === 'marketplace.settings.updated') {
      const { installation, updatedBy } = payload as { installation?: Installation; updatedBy?: Id };
      if (installation?.kind === 'automation') await this.sync(installation, { settingsChanged: type === 'marketplace.settings.updated', ...(updatedBy ? { updatedBy } : {}) });
    } else if (type === 'marketplace.uninstalled') {
      const p = payload as { orgId: Id; kind: string; slug: string };
      if (p.kind === 'automation') await this.removeFor(p.orgId, p.slug);
    }
  }

  async syncAll(): Promise<void> {
    const marketplace = this.#ctx.services.optional('marketplace');
    if (!marketplace) return;
    const orgs = await this.#ctx.db<{ id: Id }[]>`SELECT id FROM orgs`;
    for (const { id: orgId } of orgs) {
      const installed = await marketplace.getInstalled({ orgId, kind: 'automation' }).catch(() => []);
      if (installed.length === 0) continue;
      const existing = new Set((await this.#repo.list(orgId)).map((a) => a.catalogSlug).filter(Boolean));
      for (const installation of installed) if (!existing.has(installation.slug)) await this.sync(installation);
    }
  }

  async #mayEdit(automation: AutomationDef, userId: Id): Promise<boolean> {
    if (userId === automation.ownerId) return true;
    const role = await this.#ctx.identity.getOrgRole(userId, automation.orgId);
    return role !== null && roleAtLeast(role, 'admin');
  }

  async sync(installation: Installation, opts: { settingsChanged?: boolean; updatedBy?: Id } = {}): Promise<void> {
    const item = await readInstalledAutomation(this.#ctx, installation.orgId, installation.slug);
    if (!item) return;
    const { manifest, file } = item;
    const { input, missing } = fromCatalogFile(file, item.installation.settings ?? installation.settings ?? {}, {
      name: manifest.name ?? installation.slug,
      description: manifest.description ?? '',
      slug: installation.slug,
    });
    const parsed = automationInputSchema.safeParse(input);
    if (!parsed.success) {
      this.#ctx.log.warn({ slug: installation.slug, issues: parsed.error.issues }, 'catalog automation does not match the automations format');
      return;
    }
    const enabledAllowed = missing.length === 0 && installation.enabled;
    const existing = (await this.#repo.list(installation.orgId)).find((a) => a.catalogSlug === installation.slug);
    try {
      if (existing) {
        const changedBy = opts.updatedBy ?? installation.installedBy;
        const mayEdit = await this.#mayEdit(existing, changedBy);
        const needsOwner = !mayEdit && changesWhatRuns(existing, parsed.data);
        const keepsRunning = enabledAllowed && !needsOwner;
        const enable = changedBy === existing.ownerId && enabledAllowed && !existing.enabled && (existing.configMissing?.length ?? 0) > 0 && opts.settingsChanged === true;
        await this.#service.update(
          existing.id,
          {
            name: parsed.data.name,
            description: parsed.data.description ?? '',
            projectId: parsed.data.projectId ?? null,
            trigger: parsed.data.trigger,
            actions: parsed.data.actions,
            ...(keepsRunning ? (enable ? { enabled: true } : {}) : { enabled: false }),
          },
          mayEdit ? changedBy : existing.ownerId,
        );
        if (needsOwner) await askOwnerToTurnOn(this.#ctx, existing, changedBy);
        await this.#repo.setConfigMissing(existing.id, missing);
      } else {
        const created = await this.#service.createAutomation(installation.orgId, { ...parsed.data, enabled: enabledAllowed }, installation.installedBy);
        if (missing.length) await this.#repo.setConfigMissing(created.id, missing);
      }
      if (missing.length || opts.settingsChanged) {
        const updated = (await this.#repo.list(installation.orgId)).find((a) => a.catalogSlug === installation.slug);
        if (updated) await this.#ctx.bus.emit('automation.updated', { automation: updated }, { audience: { org: installation.orgId } });
      }
    } catch (err) {
      this.#ctx.log.warn({ err, slug: installation.slug }, 'catalog automation sync failed');
    }
  }

  async removeFor(orgId: Id, slug: string): Promise<void> {
    for (const a of await this.#repo.list(orgId)) {
      if (a.catalogSlug === slug) await this.#service.remove(a.id, null);
    }
  }
}
