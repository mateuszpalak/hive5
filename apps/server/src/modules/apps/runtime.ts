import type { AppActionCheckResult, Id, JsonObject } from '@hive/contracts';
import type { AppContext, AppPlugin, ToolDefinition, WebhookEvent, WebhookRequest } from '@hive/plugin-sdk';
import { appFetch, badRequest, connectionTestFailed, createPluginKv, DUPLICATE_DELIVERY, isJsonObject, notFound, oncePerDelivery, readWebhookEvents, type ModuleContext, sm } from '../../sdk.ts';
import type { ProjectMapping } from './mapping.ts';
import { fieldsOf, isSet, zodIssues, type IntegrationEmit, type IntegrationStore, type LoadedIntegration } from './store.ts';
import { errorMessage, isUuid } from '@hive/contracts';

export type IntegrationRuntime = ReturnType<typeof createIntegrationRuntime>;

export function createIntegrationRuntime(ctx: ModuleContext, store: IntegrationStore, mapping: Pick<ProjectMapping, 'withMapping' | 'withProject'>, emit: IntegrationEmit, fetchImpl: typeof fetch) {
  async function load(orgId: Id, slug: string): Promise<LoadedIntegration | null> {
    const raw = await store.rawSettings(orgId, slug);
    if (!raw || !raw.enabled) return null;
    const plugin = await store.plugin(slug, raw.version ?? undefined);
    if (!plugin) return null;
    const parsed = plugin.settingsSchema.safeParse(await mapping.withMapping(orgId, slug, raw.settings));
    if (!parsed.success) {
      ctx.log.debug({ slug, orgId, issues: zodIssues(parsed.error) }, 'integration settings invalid');
      return null;
    }
    const secretKeys = fieldsOf(plugin, store.availableApps().find((a) => a.slug === slug)?.manifest)
      .filter((f) => f.type === 'secret')
      .map((f) => f.key);
    return { slug, plugin, ctx: appContext(orgId, slug, parsed.data as JsonObject), secretKeys };
  }

  function appContext(orgId: Id, slug: string, settings: JsonObject): AppContext {
    return {
      orgId,
      settings,
      log: ctx.log.child({ app: slug, orgId }),
      kv: createPluginKv(ctx.db, slug, orgId),
      fetch: appFetch(fetchImpl),
      emit: (event, payload) => emit(orgId, slug, event, payload),
    };
  }

  async function test(orgId: Id, slug: string, draft?: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
    const plugin = await store.plugin(slug);
    if (!plugin) throw notFound(sm('integrationNotAvailable', { slug }));
    const merged: Record<string, unknown> = { ...((await store.rawSettings(orgId, slug))?.settings ?? {}) };
    for (const [k, v] of Object.entries(draft ?? {})) if (isSet(v)) merged[k] = typeof v === 'string' ? v.trim() : v;
    const parsed = plugin.settingsSchema.safeParse(await mapping.withMapping(orgId, slug, merged as JsonObject));
    if (!parsed.success)
      return {
        ok: false,
        message: `Complete the settings: ${zodIssues(parsed.error)
          .map((i) => i.path || i.message)
          .join(', ')}`,
      };
    if (!plugin.testConnection) return { ok: true, message: 'The settings are valid (the integration has no connection test)' };
    try {
      return await plugin.testConnection(appContext(orgId, slug, parsed.data as JsonObject));
    } catch (err) {
      return connectionTestFailed(err, ctx.log, { slug, orgId });
    }
  }

  async function loadAll(orgId: Id, slugs?: string[]): Promise<LoadedIntegration[]> {
    const wanted = slugs ?? store.availableApps().map((a) => a.slug);
    const loaded = await Promise.all(wanted.map((s) => load(orgId, s)));
    return loaded.filter((l): l is LoadedIntegration => l !== null);
  }

  async function webhookOrg(orgHint: string | undefined): Promise<Id | null> {
    if (orgHint) return isUuid(orgHint) ? orgHint : null;
    const orgs = await ctx.db<{ id: Id }[]>`SELECT id FROM orgs ORDER BY created_at LIMIT 2`;
    return orgs.length === 1 ? orgs[0]!.id : null;
  }

  async function receiveWebhook<T>(
    slug: string,
    req: WebhookRequest,
    orgHint: string | undefined,
    deliver: (orgId: Id, events: WebhookEvent[]) => Promise<T>,
  ): Promise<{ delivered: T } | 'unknown_app' | 'unauthorized' | 'invalid_body' | 'duplicate'> {
    const plugin = await store.plugin(slug);
    if (!plugin?.webhook) return 'unknown_app';
    const orgId = await webhookOrg(orgHint);
    const loaded = orgId ? await load(orgId, slug) : null;
    if (!orgId || !loaded?.plugin.webhook) return 'unauthorized';
    const { webhook } = loaded.plugin;
    const verified = await Promise.resolve()
      .then(() => webhook.verify(loaded.ctx, req))
      .catch((err: unknown) => {
        loaded.ctx.log.warn({ err }, 'webhook verify failed');
        return false;
      });
    if (!verified) return 'unauthorized';
    if (!isJsonObject(req.body)) return 'invalid_body';
    const outcome = await oncePerDelivery(ctx.db, { orgId, app: slug, rawBody: req.rawBody }, async () => {
      const events = await readWebhookEvents(loaded.ctx.log, () => webhook.handle(loaded.ctx, req));
      if (!events) return null;
      const enriched = await Promise.all(events.map(async (e) => ({ event: e.event, payload: await mapping.withProject(orgId, slug, e.payload) })));
      return { delivered: await deliver(orgId, enriched) };
    });
    if (outcome === DUPLICATE_DELIVERY) return 'duplicate';
    return outcome ?? 'invalid_body';
  }

  return { load, test, loadAll, receiveWebhook };
}

export function createIntegrationActions(runtime: Pick<IntegrationRuntime, 'load' | 'loadAll'>) {
  const { load, loadAll } = runtime;

  async function tools(orgId: Id, slugs?: string[]): Promise<ToolDefinition[]> {
    const out: ToolDefinition[] = [];
    for (const { plugin, ctx, slug } of await loadAll(orgId, slugs)) {
      for (const tool of plugin.tools?.(ctx) ?? []) {
        out.push({
          ...tool,
          handler: async (input, callCtx) => {
            try {
              return await tool.handler(input, callCtx);
            } catch (err) {
              ctx.log.warn({ err, tool: tool.name }, 'tool failed');
              return { content: `Error of the tool ${tool.name} (${slug}): ${errorMessage(err)}`, isError: true };
            }
          },
        });
      }
    }
    return out;
  }

  async function listActions(orgId: Id): Promise<{ action: string; app: string; description: string }[]> {
    const out: { action: string; app: string; description: string }[] = [];
    for (const { plugin, slug } of await loadAll(orgId)) {
      for (const [action, def] of Object.entries(plugin.actions ?? {})) out.push({ action, app: slug, description: def.description });
    }
    return out;
  }

  async function checkAction(orgId: Id, action: string, input: JsonObject, idempotencyKey: string): Promise<AppActionCheckResult> {
    const slug = action.split('.')[0] ?? '';
    const loaded = await load(orgId, slug);
    if (!loaded) return { status: 'unknown', reason: `Integration "${slug}" is not configured` };
    const checks = (loaded.plugin as AppPlugin & { actionChecks?: Record<string, { check(ctx: AppContext, input: Record<string, unknown>, key: string): Promise<AppActionCheckResult> }> })
      .actionChecks;
    const check = checks?.[action];
    if (!check) return { status: 'unknown', reason: `The installed version of the app "${slug}" cannot check whether the action ${action} was done (update it in the Marketplace)` };
    try {
      return await check.check(loaded.ctx, input, idempotencyKey);
    } catch (err) {
      return { status: 'unknown', reason: `Could not check the effect of the action ${action}: ${errorMessage(err)}` };
    }
  }

  async function runAction(orgId: Id, action: string, input: JsonObject): Promise<JsonObject> {
    const slug = action.split('.')[0] ?? '';
    const loaded = await load(orgId, slug);
    if (!loaded) throw badRequest(sm('integrationNotConfigured', { slug }));
    const def = loaded.plugin.actions?.[action];
    if (!def) throw notFound(sm('unknownAction', { action }));
    const parsed = def.inputSchema.safeParse(input);
    if (!parsed.success) throw badRequest(sm('invalidParametersAction', { action }), zodIssues(parsed.error));
    return def.run(loaded.ctx, parsed.data);
  }

  return { tools, listActions, checkAction, runAction };
}
