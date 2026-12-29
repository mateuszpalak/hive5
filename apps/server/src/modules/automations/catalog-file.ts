import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { itemPathSchema, type Id, type Installation, type Json, type JsonObject, isRecord, uuidOrNull } from '@hive/contracts';
import { resolveItemFile, type ModuleContext } from '../../sdk.ts';
import type { AutomationActionDef, AutomationDef, AutomationInput, AutomationTriggerDef } from './types.ts';

const catalogAutomationFileSchema = z.object({
  trigger: z.custom<AutomationTriggerDef>(isRecord, 'trigger must be an object'),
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

const catalogAutomationManifestSchema = z.looseObject({
  name: z.string().optional(),
  description: z.string().optional(),
  automation: z.looseObject({ entry: itemPathSchema.optional() }).optional(),
});

export type CatalogAutomationManifest = z.infer<typeof catalogAutomationManifestSchema>;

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
      const replyTarget = a['replyTo'] as { channelId?: string; dm?: string } | undefined;
      const replyTo = replyTarget?.channelId;
      return {
        ...id,
        kind: 'run_agent',
        agentId: str(a['agentId']) ?? '',
        ...(str(a['agentSlug']) ? { agentSlug: str(a['agentSlug'])! } : {}),
        instruction: str(a['instruction']) ?? '',
        ...(replyTo || str(a['postToChannelId']) ? { postToChannelId: replyTo || str(a['postToChannelId'])! } : {}),
        ...(replyTarget?.dm === 'owner' || a['replyToOwnerDm'] === true ? { replyToOwnerDm: true } : {}),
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
  const projectId = projectSetting ? uuidOrNull(values['projectId']) : null;
  return {
    input: { name: meta.name, description: meta.description, projectId, trigger, actions, catalogSlug: meta.slug },
    missing,
  };
}

interface InstalledAutomation {
  installation: Installation;
  manifest: CatalogAutomationManifest;
  file: CatalogAutomationFile;
}

export async function readInstalledAutomation(ctx: ModuleContext, orgId: Id, slug: string): Promise<InstalledAutomation | null> {
  const marketplace = ctx.services.optional('marketplace');
  const item = await marketplace?.getInstalledItem({ orgId, kind: 'automation', slug });
  if (!item) return null;
  const readManifest = readCatalogAutomationManifest(item.manifest);
  if (!readManifest.ok) {
    ctx.log.warn({ slug, reason: readManifest.message }, 'catalog automation manifest is malformed; skipping it');
    return null;
  }
  const manifest = readManifest.manifest;
  const entry = manifest.automation?.entry ?? 'automation.json';
  const path = await resolveItemFile(item.dir, entry);
  if (!path.ok) {
    ctx.log.warn({ slug, entry, reason: path.reason }, 'catalog automation entry is not a file inside its directory; skipping it');
    return null;
  }
  let text: string;
  try {
    text = await readFile(path.path, 'utf8');
  } catch (err) {
    ctx.log.warn({ err, slug }, 'cannot read catalog automation');
    return null;
  }
  const read = parseCatalogAutomationFile(text);
  if (!read.ok) {
    ctx.log.warn({ slug, reason: read.message }, 'catalog automation file is malformed; skipping it');
    return null;
  }
  return { installation: item.installation, manifest, file: read.file };
}

const SETTING_MARK = '\u0000setting\u0000';

type Definition = Pick<AutomationDef, 'projectId' | 'trigger' | 'actions'>;

function changedKeys(blank: object, marked: object): string[] {
  const before = blank as Record<string, unknown>;
  return Object.entries(marked)
    .filter(([key, value]) => !isDeepStrictEqual(before[key], value))
    .map(([key]) => key);
}

function stillBlank(blank: object, marked: object, current: object): boolean {
  const before = blank as Record<string, unknown>;
  const now = current as Record<string, unknown>;
  return changedKeys(blank, marked).some((key) => isDeepStrictEqual(before[key] ?? '', now[key] ?? ''));
}

function actionLacksSetting(blank: AutomationActionDef, marked: AutomationActionDef, current: AutomationActionDef | undefined): boolean {
  if (!current || current.kind !== blank.kind) return false;
  if (current.kind === 'run_agent' && current.replyToOwnerDm && changedKeys(blank, marked).every((key) => key === 'postToChannelId')) return false;
  return stillBlank(blank, marked, current);
}

const withoutContext = (action: AutomationActionDef): AutomationActionDef => (action.kind === 'run_workflow' ? { ...action, context: {} } : action);

function lacksSetting(file: CatalogAutomationFile, key: string, current: Definition): boolean {
  if (key === 'projectId' && current.projectId) return false;
  const render = (value: string) => fromCatalogFile({ ...file, settings: [{ key, default: value }] }, {}, { name: '', description: '', slug: '' }).input;
  const blank = render('');
  const marked = render(SETTING_MARK);
  if (current.trigger.kind === blank.trigger.kind && stillBlank(blank.trigger, marked.trigger, current.trigger)) return true;
  return blank.actions.some((action, i) => {
    const same = action.id ? current.actions.find((a) => a.id === action.id) : current.actions[i];
    return actionLacksSetting(withoutContext(action), withoutContext(marked.actions[i]!), same);
  });
}

export function settingsStillMissing(file: CatalogAutomationFile, missing: readonly string[], current: Definition): string[] {
  return (file.settings ?? []).filter((s) => missing.includes(s.label ?? s.key) && lacksSetting(file, s.key, current)).map((s) => s.label ?? s.key);
}

export async function missingAfterEdit(ctx: ModuleContext, current: AutomationDef, next: Definition): Promise<{ configMissing?: string[] }> {
  const missing = current.configMissing ?? [];
  if (!current.catalogSlug || missing.length === 0) return {};
  const item = await readInstalledAutomation(ctx, current.orgId, current.catalogSlug);
  return item ? { configMissing: settingsStillMissing(item.file, missing, next) } : {};
}
