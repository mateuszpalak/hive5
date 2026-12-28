import type { AppsService, Id } from '@hive/contracts';
import type { WebhookEvent, WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { JsonSecretBox } from './crypto.ts';
import { createIntegrationEditor } from './editor.ts';
import { createProjectMapping } from './mapping.ts';
import { createIntegrationActions, createIntegrationRuntime } from './runtime.ts';
import { createIntegrationStore, type IntegrationEmit } from './store.ts';
import { createAppSummaries } from './summary.ts';
import './types.ts';

export type WebhookOutcome<T> = { delivered: T } | 'unknown_app' | 'unauthorized' | 'invalid_body' | 'duplicate';
export type WebhookDelivery<T> = (orgId: Id, events: WebhookEvent[]) => Promise<T>;

export interface AppsCore extends AppsService {
  receiveWebhook<T>(slug: string, req: WebhookRequest, orgHint: string | undefined, deliver: WebhookDelivery<T>): Promise<WebhookOutcome<T>>;
}

export function createAppsService(ctx: ModuleContext): AppsCore {
  const box = new JsonSecretBox(ctx.config.sessionSecret);
  const mapping = createProjectMapping();
  const emit: IntegrationEmit = async (orgId, source, event, payload) => {
    const automations = ctx.services.optional('appAutomations');
    if (!automations || !(await automations.isOn(orgId))) return;
    const mapped = await mapping.withProject(orgId, source, payload);
    await automations.emitTrigger({ orgId, kind: 'webhook', source, event, payload: mapped });
    await ctx.bus.emit('integration.event', { orgId, app: source, event, payload: mapped });
  };
  const webhookUrl = (slug: string, orgId: Id) => `${ctx.config.baseUrl}/api/plugins/${slug}/webhook?org=${orgId}`;
  const store = createIntegrationStore(ctx, box);
  const summaries = createAppSummaries(ctx, store, mapping, webhookUrl);
  const editor = createIntegrationEditor(ctx, box, store, mapping, summaries.summary);
  const runtime = createIntegrationRuntime(ctx, store, mapping, emit);
  const actions = createIntegrationActions(runtime);

  return {
    availableApps: () => store.availableApps().map((a) => ({ slug: a.slug, version: a.version, name: a.manifest.name, icon: a.manifest.icon ?? null, webhooks: [...a.manifest.app.webhooks] })),
    async appSettings(orgId, app) {
      const raw = await store.rawSettings(orgId, app);
      return raw ? { enabled: raw.enabled, settings: raw.settings } : null;
    },
    registerAppMapping: (m) => mapping.register(m),
    withProject: (orgId, app, payload) => mapping.withProject(orgId, app, payload),
    summary: (orgId, app) => summaries.summary(orgId, app),
    list: (orgId) => summaries.list(orgId),
    save: (orgId, app, input, userId) => editor.save(orgId, app, input, userId),
    remove: (orgId, app, userId) => editor.remove(orgId, app, userId),
    test: (orgId, app, draft) => runtime.test(orgId, app, draft),
    load: (orgId, app) => runtime.load(orgId, app),
    tools: (orgId, slugs) => actions.tools(orgId, slugs),
    listActions: (orgId) => actions.listActions(orgId),
    runAction: (orgId, action, input) => actions.runAction(orgId, action, input),
    checkAction: (orgId, action, input, key) => actions.checkAction(orgId, action, input, key),
    receiveWebhook: (slug, req, orgHint, deliver) => runtime.receiveWebhook(slug, req, orgHint, deliver),
  };
}
