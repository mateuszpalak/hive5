import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { itemPathSchema, type Id, type Installation, type Json, type JsonObject } from '@hive/contracts';
import { resolveItemFile, type ModuleContext } from '../../sdk.ts';
import type { AutomationsRepo } from './repo.ts';
import { automationInputSchema } from './schemas.ts';
import type { AutomationsCore } from './service.ts';
import type { AutomationActionDef, AutomationInput, AutomationTriggerDef } from './types.ts';

/**
 * Marketplace automations (`catalog/automations/<slug>/<ver>/automation.json`, format owned by the
 * marketplace module) become real automations when installed:
 * - `{{settings.<key>}}` is filled with the installation settings (or the setting's default),
 * - an automation with a missing required setting is created disabled,
 * - updates / settings changes re-sync it, uninstall deletes it.
 */

const isPlainObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Shape of a catalog `automation.json`. The trigger is only checked to be an object here: it may
 * hold `{{settings.…}}` placeholders, and the filled-in result is validated by
 * `automationInputSchema` before anything is stored.
 */
const catalogAutomationFileSchema = z.object({
  trigger: z.custom<AutomationTriggerDef>(isPlainObject, 'trigger must be an object'),
  actions: z.array(z.looseObject({ id: z.string().optional(), kind: z.string() })),
  settings: z
    .array(
      z.object({
        key: z.string(),
        label: z.string().optional(),
        required: z.boolean().optional(),
        default: z.union([z.string(), z.number(), z.boolean()]).optional(),
      }),
    )
    .optional(),
});

export type CatalogAutomationFile = z.infer<typeof catalogAutomationFileSchema>;
type CatalogAction = CatalogAutomationFile['actions'][number];

/** Parse the text of a catalog `automation.json`; a malformed file is an error message, never a throw. */
export function parseCatalogAutomationFile(text: string): { ok: true; file: CatalogAutomationFile } | { ok: false; message: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, message: 'automation.json is not valid JSON' };
  }
  const parsed = catalogAutomationFileSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { ok: false, message: `automation.json has an unexpected shape at ${issue?.path.join('.') || 'the top level'}: ${issue?.message ?? 'invalid'}` };
  }
  return { ok: true, file: parsed.data };
}

/**
 * The part of an installed automation's manifest the bridge reads. The marketplace validated the
 * manifest at install time, but `InstalledItem.manifest` is a plain JSON object to us.
 */
const catalogAutomationManifestSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional(),
  automation: z.looseObject({ entry: itemPathSchema.optional() }).optional(),
});

export type CatalogAutomationManifest = z.infer<typeof catalogAutomationManifestSchema>;

/** Read the manifest fields the bridge uses; an unexpected shape is an error message, never a throw. */
export function readCatalogAutomationManifest(manifest: unknown): { ok: true; manifest: CatalogAutomationManifest } | { ok: false; message: string } {
  const parsed = catalogAutomationManifestSchema.safeParse(manifest);
  if (parsed.success) return { ok: true, manifest: parsed.data };
  const issue = parsed.error.issues[0];
  return { ok: false, message: `manifest has an unexpected shape at ${issue?.path.join('.') || 'the top level'}: ${issue?.message ?? 'invalid'}` };
}

const SETTINGS_RE = /\{\{\s*settings\.([a-zA-Z0-9_]+)\s*\}\}/g;

function fillSettings<T>(value: T, values: Record<string, Json>): T {
  if (typeof value === 'string') {
    return value.replace(SETTINGS_RE, (_m, key: string) => {
      const v = values[key];
      return v === undefined || v === null ? '' : String(v);
    }) as T;
  }
  if (Array.isArray(value)) return value.map((v) => fillSettings(v, values)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = fillSettings(v, values);
    return out as T;
  }
  return value;
}

const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

function convertAction(a: CatalogAction): AutomationActionDef | null {
  const id = a.id ? { id: a.id } : {};
  switch (a.kind) {
    case 'run_agent': {
      const replyTo = (a['replyTo'] as { channelId?: string } | undefined)?.channelId;
      return {
        ...id,
        kind: 'run_agent',
        agentId: str(a['agentId']) ?? '',
        ...(str(a['agentSlug']) ? { agentSlug: str(a['agentSlug'])! } : {}),
        instruction: str(a['instruction']) ?? '',
        ...(replyTo || str(a['postToChannelId']) ? { postToChannelId: replyTo || str(a['postToChannelId'])! } : {}),
        ...(str(a['noChangesMarker']) ? { noChangesMarker: str(a['noChangesMarker'])! } : {}),
      };
    }
    case 'run_workflow': {
      const context = (a['context'] as JsonObject | undefined) ?? {};
      const taskId = str(context['taskId']) ?? str(a['taskId']);
      return {
        ...id,
        kind: 'run_workflow',
        workflowId: str(a['workflowId']) ?? '',
        ...(str(a['workflowSlug']) ? { workflowSlug: str(a['workflowSlug'])! } : {}),
        context,
        ...(taskId ? { taskId } : {}),
      };
    }
    case 'create_task': {
      const assignee = a['assignee'] as { kind?: 'user' | 'agent'; slugOrId?: string } | undefined;
      return {
        ...id,
        kind: 'create_task',
        projectId: str(a['projectId']) ?? '',
        title: str(a['title']) ?? '',
        ...(str(a['description']) ? { description: str(a['description'])! } : {}),
        ...(str(a['priority']) ? { priority: str(a['priority']) as 'none' } : {}),
        ...(Array.isArray(a['labels']) ? { labels: (a['labels'] as unknown[]).filter((l): l is string => typeof l === 'string') } : {}),
        ...(assignee?.kind && assignee.slugOrId ? { assignee: { kind: assignee.kind, slugOrId: assignee.slugOrId } } : {}),
        ...(str(a['dedupeKey']) ? { dedupeKey: str(a['dedupeKey'])! } : {}),
      };
    }
    case 'post_message':
      return { ...id, kind: 'post_message', channelId: str(a['channelId']) ?? '', body: str(a['body']) ?? '' };
    default:
      return null;
  }
}

/** Convert a catalog file + installation settings into an automation input. */
export function fromCatalogFile(file: CatalogAutomationFile, settings: JsonObject, meta: { name: string; description: string; slug: string }): { input: AutomationInput; missing: string[] } {
  const values: Record<string, Json> = {};
  for (const s of file.settings ?? []) {
    const v = settings[s.key];
    values[s.key] = v !== undefined && v !== null && v !== '' ? v : (s.default ?? '');
  }
  const missing = (file.settings ?? []).filter((s) => s.required && (values[s.key] === '' || values[s.key] === undefined)).map((s) => s.label ?? s.key);
  const trigger = fillSettings(file.trigger, values);
  const actions = file.actions.map((a) => convertAction(fillSettings(a, values))).filter((a): a is AutomationActionDef => a !== null);
  const projectSetting = (file.settings ?? []).find((s) => s.key === 'projectId');
  const projectId = projectSetting && typeof values['projectId'] === 'string' && /^[0-9a-f-]{36}$/i.test(values['projectId']) ? values['projectId'] : null;
  return {
    input: { name: meta.name, description: meta.description, projectId, trigger, actions, catalogSlug: meta.slug },
    missing,
  };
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

  /** bus.onAny listener for marketplace events. */
  async onEvent(type: string, payload: unknown): Promise<void> {
    if (type === 'marketplace.installed' || type === 'marketplace.updated' || type === 'marketplace.settings.updated') {
      const installation = (payload as { installation?: Installation }).installation;
      if (installation?.kind === 'automation') await this.sync(installation, { settingsChanged: type === 'marketplace.settings.updated' });
    } else if (type === 'marketplace.uninstalled') {
      const p = payload as { orgId: Id; kind: string; slug: string };
      if (p.kind === 'automation') await this.removeFor(p.orgId, p.slug);
    }
  }

  /** Startup: create automations for installed catalog items that have none yet. */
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

  async sync(installation: Installation, opts: { settingsChanged?: boolean } = {}): Promise<void> {
    const marketplace = this.#ctx.services.optional('marketplace');
    if (!marketplace) return;
    const item = await marketplace.getInstalledItem({ orgId: installation.orgId, kind: 'automation', slug: installation.slug });
    if (!item) return;
    const readManifest = readCatalogAutomationManifest(item.manifest);
    if (!readManifest.ok) {
      this.#ctx.log.warn({ slug: installation.slug, reason: readManifest.message }, 'catalog automation manifest is malformed; skipping it');
      return;
    }
    const manifest = readManifest.manifest;
    const entry = manifest.automation?.entry ?? 'automation.json';
    const path = await resolveItemFile(item.dir, entry);
    if (!path.ok) {
      this.#ctx.log.warn({ slug: installation.slug, entry, reason: path.reason }, 'catalog automation entry is not a file inside its directory; skipping it');
      return;
    }
    let text: string;
    try {
      text = await readFile(path.path, 'utf8');
    } catch (err) {
      this.#ctx.log.warn({ err, slug: installation.slug }, 'cannot read catalog automation');
      return;
    }
    const read = parseCatalogAutomationFile(text);
    if (!read.ok) {
      this.#ctx.log.warn({ slug: installation.slug, reason: read.message }, 'catalog automation file is malformed; skipping it');
      return;
    }
    const file = read.file;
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
        // it was off only because settings were missing → completing them switches it on
        const enable = enabledAllowed && !existing.enabled && (existing.configMissing?.length ?? 0) > 0 && opts.settingsChanged === true;
        await this.#service.update(
          existing.id,
          {
            name: parsed.data.name,
            description: parsed.data.description ?? '',
            projectId: parsed.data.projectId ?? null,
            trigger: parsed.data.trigger,
            actions: parsed.data.actions,
            ...(enabledAllowed ? (enable ? { enabled: true } : {}) : { enabled: false }),
          },
          existing.ownerId,
        );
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
