import type { Id, JsonObject } from '@hive/contracts';
import type { AppContext, ToolDefinition } from '@hive/plugin-sdk';
import { appFetch, connectionTestFailed, createPluginKv, HttpError, notFound, sm } from '../../../sdk.ts';
import { revealSettings } from '../secrets.ts';
import type { AppHandle } from '../types.ts';
import type { MarketplaceDeps } from './deps.ts';
import { view } from './views.ts';

export function createAppRuntime(deps: Pick<MarketplaceDeps, 'ctx' | 'db' | 'bus' | 'log' | 'box' | 'orgIndex' | 'getRow'>) {
  const { ctx, db, bus, log, box, orgIndex, getRow } = deps;

  async function appHandle(orgId: Id, slug: string): Promise<AppHandle> {
    const row = await getRow(orgId, 'app', slug);
    if (!row) throw notFound(sm('appNotInstalled', { slug }));
    if (!row.enabled) throw new HttpError(409, 'disabled', sm('appTurnedOff', { slug }));
    const index = await orgIndex(orgId);
    if (!index.get('app', slug, row.version)?.codeDir) throw new HttpError(503, 'plugin_unavailable', sm('codeAppNotAvailableServer', { slug, version: row.version }));
    const plugin = await ctx.plugins.getApp(slug, row.version);
    const raw = revealSettings(box, row.settings, (key, err) => log.warn({ err, slug, key }, 'cannot decrypt setting'));
    const parsed = plugin.settingsSchema.safeParse(raw);
    if (!parsed.success) {
      throw new HttpError(409, 'settings_invalid', sm('completeAppSettings', { name: plugin.name, fields: parsed.error.issues.map((i) => i.path.join('.') || i.message).join(', ') }));
    }
    const pluginLog = log.child({ app: slug, orgId });
    const context: AppContext = {
      orgId,
      settings: parsed.data as JsonObject,
      log: pluginLog,
      kv: createPluginKv(db, slug, orgId),
      fetch: appFetch(globalThis.fetch.bind(globalThis)),
      emit: async (event, payload) => {
        await bus.emit('integration.event', { orgId, app: slug, event, payload });
        const automations = ctx.services.optional('appAutomations');
        if (automations) await automations.emitTrigger({ orgId, kind: 'webhook', source: slug, event, payload });
      },
    };
    return { plugin, context, installation: view(row, index) };
  }

  return {
    getAppContext: ({ orgId, slug }: { orgId: Id; slug: string }) => appHandle(orgId, slug),

    async getAppTools({ orgId, slug }: { orgId: Id; slug: string }) {
      try {
        const { plugin, context } = await appHandle(orgId, slug);
        return (plugin.tools?.(context) ?? []) as ToolDefinition[];
      } catch (err) {
        log.debug({ err, slug }, 'app tools unavailable');
        return [];
      }
    },

    async runAppAction({ orgId, action, input }: { orgId: Id; action: string; input: unknown }) {
      const slug = action.split('.')[0] ?? '';
      const { plugin, context } = await appHandle(orgId, slug);
      const def = plugin.actions?.[action];
      if (!def) throw notFound(sm('appNoAction', { slug, action }));
      return def.run(context, def.inputSchema.parse(input));
    },

    async testConnection({ orgId, slug }: { orgId: Id; slug: string }) {
      try {
        const { plugin, context } = await appHandle(orgId, slug);
        if (!plugin.testConnection) return { ok: true, message: 'The app has no connection test' };
        return await plugin.testConnection(context);
      } catch (err) {
        if (err instanceof HttpError) return { ok: false, message: err.message };
        return connectionTestFailed(err, log, { slug, orgId });
      }
    },
  };
}
