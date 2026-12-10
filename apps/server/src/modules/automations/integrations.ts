import type { AppProjectMapping, Id, JsonObject } from '@hive/contracts';
import type { ToolDefinition, WebhookEvent, WebhookRequest } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { JsonSecretBox } from './crypto.ts';
import { createIntegrationEditor } from './integrations/editor.ts';
import { createProjectMapping, type ProjectMapping } from './integrations/mapping.ts';
import { createIntegrationActions, createIntegrationRuntime, type IntegrationRuntime } from './integrations/runtime.ts';
import { createIntegrationStore, type IntegrationEmit, type IntegrationStore, type LoadedIntegration, type RawIntegrationSettings } from './integrations/store.ts';
import { createIntegrationCatalog, createIntegrationSummaries, type IntegrationSummaries } from './integrations/summary.ts';
import type { PollersRepo, SeenEvents } from './polling.ts';
import type { ActionCheckResult, IntegrationSummary } from './types.ts';

export type { IntegrationEmit, LoadedIntegration } from './integrations/store.ts';

export class Integrations {
  readonly #ctx: ModuleContext;
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args);
  #pollers: PollersRepo | null = null;
  #seen: SeenEvents | null = null;
  readonly #store: IntegrationStore;
  readonly #mapping: ProjectMapping;
  readonly #summaries: IntegrationSummaries;
  readonly #catalog: ReturnType<typeof createIntegrationCatalog>;
  readonly #editor: ReturnType<typeof createIntegrationEditor>;
  readonly #runtime: IntegrationRuntime;
  readonly #actions: ReturnType<typeof createIntegrationActions>;

  attachDelivery(pollers: PollersRepo, seen: SeenEvents): void {
    this.#pollers = pollers;
    this.#seen = seen;
  }

  constructor(ctx: ModuleContext, emit: IntegrationEmit) {
    this.#ctx = ctx;
    const box = new JsonSecretBox(ctx.config.sessionSecret);
    const links = () => ({ pollers: this.#pollers, seen: this.#seen });
    this.#store = createIntegrationStore(ctx, box);
    this.#mapping = createProjectMapping();
    this.#summaries = createIntegrationSummaries(ctx, this.#store, this.#mapping, links, (slug, orgId) => this.webhookUrl(slug, orgId));
    this.#catalog = createIntegrationCatalog(ctx, this.#store, links, this.#summaries.summary);
    this.#editor = createIntegrationEditor(ctx, box, this.#store, this.#mapping, this.#summaries.summary);
    this.#runtime = createIntegrationRuntime(ctx, this.#store, this.#mapping, emit, (...args) => this.fetchImpl(...args));
    this.#actions = createIntegrationActions(this.#runtime);
  }

  webhookUrl(slug: string, orgId: Id): string {
    return `${this.#ctx.config.baseUrl}/api/plugins/${slug}/webhook?org=${orgId}`;
  }

  availableApps() {
    return this.#store.availableApps();
  }

  rawSettings(orgId: Id, slug: string): Promise<RawIntegrationSettings | null> {
    return this.#store.rawSettings(orgId, slug);
  }

  summary(orgId: Id, slug: string): Promise<IntegrationSummary> {
    return this.#summaries.summary(orgId, slug);
  }

  delivery(...args: Parameters<IntegrationSummaries['delivery']>) {
    return this.#summaries.delivery(...args);
  }

  setPolling(orgId: Id, slug: string, input: { enabled: boolean; intervalSeconds?: number | undefined }, userId: Id): Promise<IntegrationSummary> {
    return this.#catalog.setPolling(orgId, slug, input, userId);
  }

  list(orgId: Id): Promise<IntegrationSummary[]> {
    return this.#catalog.list(orgId);
  }

  save(orgId: Id, slug: string, input: { enabled?: boolean | undefined; settings?: Record<string, unknown> | undefined }, userId: Id): Promise<IntegrationSummary> {
    return this.#editor.save(orgId, slug, input, userId);
  }

  remove(orgId: Id, slug: string, userId: Id): Promise<void> {
    return this.#editor.remove(orgId, slug, userId);
  }

  load(orgId: Id, slug: string): Promise<LoadedIntegration | null> {
    return this.#runtime.load(orgId, slug);
  }

  test(orgId: Id, slug: string, draft?: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
    return this.#runtime.test(orgId, slug, draft);
  }

  loadAll(orgId: Id, slugs?: string[]): Promise<LoadedIntegration[]> {
    return this.#runtime.loadAll(orgId, slugs);
  }

  tools(orgId: Id, slugs?: string[]): Promise<ToolDefinition[]> {
    return this.#actions.tools(orgId, slugs);
  }

  listActions(orgId: Id): Promise<{ action: string; app: string; description: string }[]> {
    return this.#actions.listActions(orgId);
  }

  checkAction(orgId: Id, action: string, input: JsonObject, idempotencyKey: string): Promise<ActionCheckResult> {
    return this.#actions.checkAction(orgId, action, input, idempotencyKey);
  }

  runAction(orgId: Id, action: string, input: JsonObject): Promise<JsonObject> {
    return this.#actions.runAction(orgId, action, input);
  }

  receiveWebhook(slug: string, req: WebhookRequest, orgHint?: string): Promise<{ orgId: Id; events: WebhookEvent[] } | 'unknown_app' | 'unauthorized'> {
    return this.#runtime.receiveWebhook(slug, req, orgHint);
  }

  withProject(orgId: Id, slug: string, payload: JsonObject): Promise<JsonObject> {
    return this.#mapping.withProject(orgId, slug, payload);
  }

  registerMapping(mapping: AppProjectMapping): () => void {
    return this.#mapping.register(mapping);
  }
}
