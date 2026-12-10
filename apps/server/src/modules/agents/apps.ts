import type { Id } from '@hive/contracts';
import type { AppContext, ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { createPluginKv } from '../../sdk.ts';

export interface AppToolsResult {
  tools: ToolDefinition[];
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
          unavailable.push({ slug, reason: 'the app is not installed or is turned off' });
          continue;
        }
        const automations = ctx.services.optional('automations');
        const mapped = automations ? await automations.appTools(input.orgId, [slug]).catch(() => []) : [];
        const list = mapped.length > 0 ? mapped : await marketplace.getAppTools({ orgId: input.orgId, slug });
        if (list.length === 0) unavailable.push({ slug, reason: 'no tools; check the app settings' });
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
      unavailable.push({ slug, reason: err instanceof Error ? err.message : 'loading error' });
    }
  }
  return { tools, unavailable };
}
