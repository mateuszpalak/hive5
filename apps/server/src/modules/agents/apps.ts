import type { Id, JsonObject } from '@hive/contracts';
import type { AppContext, ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { createPluginKv } from '../../sdk.ts';

/**
 * Tools of the integrations (app plugins: github, linear, sentry …) assigned to an agent.
 *
 * The marketplace module owns installations and their encrypted settings, so we prefer its
 * `getAppTools({ orgId, slug })` (decrypted settings, enabled check). Both it and
 * `getInstalledItem` are looked up at call time — without the marketplace module the app plugin
 * is loaded directly with empty settings (useful for apps that need no configuration).
 */

export interface AppToolsResult {
  tools: ToolDefinition[];
  /** apps assigned to the agent but not installed / failing to load (shown in the transcript) */
  unavailable: { slug: string; reason: string }[];
}

function prefixed(slug: string, tool: ToolDefinition): ToolDefinition {
  const prefix = `${slug.replace(/-/g, '_')}_`;
  return tool.name.startsWith(prefix) ? tool : { ...tool, name: `${prefix}${tool.name}` };
}

export async function loadAppTools(ctx: ModuleContext, input: { orgId: Id; apps: string[] }): Promise<AppToolsResult> {
  const tools: ToolDefinition[] = [];
  const unavailable: AppToolsResult['unavailable'] = [];
  const names = new Set<string>();
  const add = (slug: string, list: ToolDefinition[]) => {
    for (const t of list.map((x) => prefixed(slug, x))) {
      if (names.has(t.name)) continue;
      names.add(t.name);
      tools.push(t);
    }
  };
  if (input.apps.length === 0) return { tools, unavailable };
  const marketplace = ctx.services.optional('marketplace');

  for (const slug of [...new Set(input.apps)]) {
    try {
      if (marketplace) {
        const item = await marketplace.getInstalledItem({ orgId: input.orgId, kind: 'app', slug });
        if (!item || item.installation.enabled === false) {
          unavailable.push({ slug, reason: 'aplikacja nie jest zainstalowana lub jest wyłączona' });
          continue;
        }
        // automations' integration loader merges the project ↔ repo / Sentry project mapping into the
        // app settings; fall back to the marketplace's plain installation settings
        const automations = ctx.services.optional('automations');
        const mapped = automations ? await automations.appTools(input.orgId, [slug]).catch(() => []) : [];
        const list = mapped.length > 0 ? mapped : await marketplace.getAppTools({ orgId: input.orgId, slug });
        if (list.length === 0) unavailable.push({ slug, reason: 'brak narzędzi — sprawdź ustawienia aplikacji' });
        add(slug, list);
        continue;
      }
      const app = await ctx.plugins.getApp(slug);
      if (!app.tools) continue;
      const appCtx: AppContext = {
        orgId: input.orgId,
        settings: {},
        log: ctx.log.child({ app: slug }),
        kv: createPluginKv(ctx.db, slug, input.orgId),
        fetch: globalThis.fetch.bind(globalThis),
        emit: async (event, payload) => {
          await ctx.services.optional('automations')?.emitTrigger({ orgId: input.orgId, kind: 'webhook', source: slug, event, payload });
        },
      };
      add(slug, app.tools(appCtx));
    } catch (err) {
      ctx.log.warn({ err, slug }, 'app tools unavailable');
      unavailable.push({ slug, reason: err instanceof Error ? err.message : 'błąd ładowania' });
    }
  }
  return { tools, unavailable };
}
