import { isDeepStrictEqual } from 'node:util';
import { roleAtLeast, type Id, type Installation, type JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { fromCatalogFile, readInstalledAutomation, settingsStillMissing, type CatalogAutomationFile } from './catalog-file.ts';
import { mergeCatalogDefinition, type CatalogDefinition } from './catalog-merge.ts';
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

interface SyncOptions {
  settingsChanged?: boolean;
  updatedBy?: Id;
}

interface Rendered {
  file: CatalogAutomationFile;
  settings: JsonObject;
  missing: string[];
  input: AutomationInput;
  definition: CatalogDefinition;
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
      const existing = new Map((await this.#repo.list(orgId)).map((a) => [a.catalogSlug, a]));
      for (const installation of installed) {
        const automation = existing.get(installation.slug);
        await (automation ? this.#rememberBase(automation, installation) : this.sync(installation));
      }
    }
  }

  async #mayEdit(automation: AutomationDef, userId: Id): Promise<boolean> {
    if (userId === automation.ownerId) return true;
    const role = await this.#ctx.identity.getOrgRole(userId, automation.orgId);
    return role !== null && roleAtLeast(role, 'admin');
  }

  async #render(installation: Installation): Promise<Rendered | null> {
    const item = await readInstalledAutomation(this.#ctx, installation.orgId, installation.slug);
    if (!item) return null;
    const { manifest, file } = item;
    const settings = item.installation.settings ?? installation.settings ?? {};
    const { input, missing } = fromCatalogFile(file, settings, { name: manifest.name ?? installation.slug, description: manifest.description ?? '', slug: installation.slug });
    const parsed = automationInputSchema.safeParse(input);
    if (!parsed.success) {
      this.#ctx.log.warn({ slug: installation.slug, issues: parsed.error.issues }, 'catalog automation does not match the automations format');
      return null;
    }
    const { name, description, projectId, trigger, actions } = parsed.data;
    return { file, settings, missing, input: parsed.data, definition: { name, description: description ?? '', projectId: projectId ?? null, trigger: normalizeTrigger(trigger), actions } };
  }

  async #rememberBase(automation: AutomationDef, installation: Installation): Promise<void> {
    if (await this.#repo.catalogBase(automation.id)) return;
    const rendered = await this.#render(installation);
    if (rendered) await this.#repo.fillCatalogBase(automation.id, rendered.definition);
  }

  async #apply(existing: AutomationDef, installation: Installation, rendered: Rendered, opts: SyncOptions): Promise<string[]> {
    const changedBy = opts.updatedBy ?? installation.installedBy;
    const values = new Set(Object.values(rendered.settings).filter((value) => typeof value === 'string' && value !== ''));
    const base = await this.#repo.catalogBase(existing.id);
    const merged = mergeCatalogDefinition(base, existing, rendered.definition, (value) => opts.settingsChanged === true && values.has(value as string));
    const missing = settingsStillMissing(rendered.file, rendered.missing, merged);
    const complete = missing.length === 0 && installation.enabled;
    const mayEdit = await this.#mayEdit(existing, changedBy);
    const needsOwner = !mayEdit && changesWhatRuns(existing, merged);
    const enable = changedBy === existing.ownerId && !existing.enabled && (existing.configMissing?.length ?? 0) > 0 && opts.settingsChanged === true;
    const state = complete && !needsOwner ? (enable ? { enabled: true } : {}) : { enabled: false };
    await this.#service.update(existing.id, { ...merged, ...state }, mayEdit ? changedBy : existing.ownerId);
    if (needsOwner) await askOwnerToTurnOn(this.#ctx, existing, changedBy);
    await this.#repo.setCatalogState(existing.id, { missing, base: rendered.definition });
    return missing;
  }

  async sync(installation: Installation, opts: SyncOptions = {}): Promise<void> {
    const rendered = await this.#render(installation);
    if (!rendered) return;
    const existing = (await this.#repo.list(installation.orgId)).find((a) => a.catalogSlug === installation.slug);
    try {
      let missing = rendered.missing;
      if (existing) {
        missing = await this.#apply(existing, installation, rendered, opts);
      } else {
        const created = await this.#service.createAutomation(installation.orgId, { ...rendered.input, enabled: missing.length === 0 && installation.enabled }, installation.installedBy);
        await this.#repo.setCatalogState(created.id, { missing, base: rendered.definition });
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
