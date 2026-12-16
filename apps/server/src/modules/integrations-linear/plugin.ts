import type { Id, TaskColumn } from '@hive/contracts';
import type { AppPlugin } from '@hive/plugin-sdk';
import { appFetch, createPluginKv, HttpError, sm, type ModuleContext } from '../../sdk.ts';
import { isSyncPlugin, MODULE_ID, type Ctx, type LinearTaskFieldsLike, type Resolved } from './types.ts';
import { errorMessage } from '@hive/contracts';

export function moduleOff(): HttpError {
  return new HttpError(404, 'module_off', sm('moduleOff', { module: MODULE_ID }), { module: MODULE_ID });
}

export function webhookUrl(baseUrl: string, orgId: Id): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/plugins/linear/webhook?org=${orgId}`;
}

export function resolveStatus(columns: TaskColumn[], fields: Pick<LinearTaskFieldsLike, 'status' | 'stateName'>): string {
  const first = columns[0]?.key ?? 'backlog';
  if (columns.some((c) => c.key === fields.status)) return fields.status;
  const name = fields.stateName?.trim().toLowerCase();
  if (name) {
    const byName = columns.find((c) => c.name.trim().toLowerCase() === name || c.key === name.replace(/[^a-z0-9]+/g, '_'));
    if (byName) return byName.key;
  }
  if (fields.status === 'done') return columns.find((c) => c.isDone)?.key ?? columns.at(-1)?.key ?? first;
  return first;
}

export async function isModuleOn(ctx: ModuleContext, orgId: Id): Promise<boolean> {
  return (await ctx.services.optional('modules')?.isEnabled(orgId, MODULE_ID)) ?? true;
}

export async function resolveLinear(ctx: ModuleContext, orgId: Id): Promise<Resolved | null> {
  const { db, log } = ctx;
  const marketplace = ctx.services.optional('marketplace');
  if (!marketplace) return null;
  const installed = await marketplace.getInstalledItem({ orgId, kind: 'app', slug: 'linear' }).catch((err: unknown) => {
    log.warn({ err, orgId }, 'tasks/linear: marketplace lookup failed');
    return null;
  });
  if (!installed || !installed.installation.enabled) return null;
  let plugin: AppPlugin;
  try {
    plugin = await ctx.plugins.getApp('linear', installed.installation.version).catch(() => ctx.plugins.getApp('linear'));
  } catch (err) {
    return { ok: false, reason: 'misconfigured', error: `Cannot load the Linear plugin: ${errorMessage(err)}` };
  }
  if (!isSyncPlugin(plugin)) return { ok: false, reason: 'misconfigured', error: 'This version of the Linear plugin does not support task sync' };
  const raw = (await marketplace.getAppSettings({ orgId, slug: 'linear' }).catch(() => null)) ?? installed.installation.settings;
  const parsed = plugin.settingsSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, reason: 'misconfigured', error: `Complete the Linear settings: ${parsed.error.issues.map((i) => i.message).join(', ')}` };
  }
  const settings = parsed.data;
  const appCtx: Ctx = {
    orgId,
    settings,
    log: log.child({ plugin: 'linear', orgId }),
    kv: createPluginKv(db, 'linear', orgId),
    fetch: appFetch((input, init) => globalThis.fetch(input, init)),
    emit: async (event, payload) => {
      await ctx.services.optional('automations')?.emitTrigger({ orgId, kind: 'webhook', source: 'linear', event, payload });
    },
  };
  return { ok: true, plugin, appCtx, settings };
}
