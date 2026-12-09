import { z } from 'zod';
import type { Id, Json, JsonObject, MarketplaceService } from '@hive/contracts';
import type { AppContext, AppPlugin, AppManifest, SettingsField, ToolDefinition, WebhookEvent, WebhookRequest } from '@hive/plugin-sdk';
import { badRequest, createPluginKv, notFound, type ModuleContext, sm } from '../../sdk.ts';
import { SecretBox } from './crypto.ts';
import { clampInterval, DEFAULT_POLL_INTERVAL_SECONDS, pollersOf, toPollerStatus, type PollersRepo, type SeenEvents } from './polling.ts';
import type { ActionCheckResult, IntegrationDelivery, IntegrationSummary } from './types.ts';

interface IntegrationRow {
  orgId: Id;
  slug: string;
  enabled: boolean;
  settings: JsonObject;
  secrets: string | null;
  updatedAt: string;
}

export interface LoadedIntegration {
  slug: string;
  plugin: AppPlugin;
  ctx: AppContext;
  /** keys of settings fields of type `secret` (tokens, API keys); never exposed to templates or errors */
  secretKeys: string[];
}

export type IntegrationEmit = (orgId: Id, source: string, event: string, payload: JsonObject) => Promise<void>;

/**
 * The marketplace module owns app installations and their encrypted settings (and agents read
 * app tools from there). When it is loaded, settings are read/written through it; the
 * automations table then only keeps extras the manifest does not declare (project mappings).
 * Without the marketplace, the automations table stores everything (secrets sealed).
 * Methods are duck-typed: they are marketplace extensions, not part of the shared contract.
 */

/** What `#box.seal(secrets)` stores: secret settings by key, values stringified. */
const sealedSecretsSchema = z.record(z.string(), z.string());

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Project-settings keys (core `projects.settings`) used to map external resources to projects. */
const CORE_PROJECT_KEYS: Record<string, { payloadKey: string; settingsKey: string; mappingKey: string; valueKey: string }> = {
  github: { payloadKey: 'repo', settingsKey: 'githubRepo', mappingKey: 'repos', valueKey: 'repo' },
  sentry: { payloadKey: 'sentryProject', settingsKey: 'sentryProject', mappingKey: 'projects', valueKey: 'sentryProject' },
};

function zodIssues(err: unknown): { path: string; message: string }[] {
  const issues = (err as { issues?: { path: (string | number)[]; message: string }[] }).issues ?? [];
  return issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

function isSet(v: unknown): boolean {
  return v !== undefined && v !== null && v !== '';
}

/**
 * Runtime for app plugins (GitHub, Sentry …) used by automations:
 * - per-org settings (via the marketplace when present, else sealed in our own table),
 * - AppContext construction (kv, fetch, emit → automations trigger),
 * - agent tools and workflow actions of configured apps,
 * - webhook verification + dispatch (`/api/plugins/<slug>/webhook`).
 */
export class Integrations {
  readonly #ctx: ModuleContext;
  readonly #box: SecretBox;
  readonly #emit: IntegrationEmit;
  /** resolved at call time so tests can `vi.stubGlobal('fetch')` */
  fetchImpl: typeof fetch = (...args) => globalThis.fetch(...args);
  #pollers: PollersRepo | null = null;
  #seen: SeenEvents | null = null;

  /** delivery status (webhook / polling) needs the polling tables */
  attachDelivery(pollers: PollersRepo, seen: SeenEvents): void {
    this.#pollers = pollers;
    this.#seen = seen;
  }

  constructor(ctx: ModuleContext, emit: IntegrationEmit) {
    this.#ctx = ctx;
    this.#box = new SecretBox(ctx.config.sessionSecret);
    this.#emit = emit;
  }

  webhookUrl(slug: string, orgId: Id): string {
    return `${this.#ctx.config.baseUrl}/api/plugins/${slug}/webhook?org=${orgId}`;
  }

  #marketplace(): MarketplaceService | null {
    return this.#ctx.services.optional('marketplace') ?? null;
  }

  /** Every app plugin found in plugins/ (active or highest version). */
  availableApps(): { slug: string; version: string; manifest: AppManifest }[] {
    const seen = new Map<string, { slug: string; version: string; manifest: AppManifest }>();
    for (const info of this.#ctx.plugins.available()) {
      if (info.manifest.kind !== 'app' || seen.has(info.slug)) continue;
      const version = this.#ctx.plugins.activeVersion(info.slug) ?? info.version;
      const active = this.#ctx.plugins.available(info.slug).find((v) => v.version === version) ?? info;
      seen.set(info.slug, { slug: info.slug, version: active.version, manifest: active.manifest as AppManifest });
    }
    return [...seen.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async #plugin(slug: string, version?: string): Promise<AppPlugin | null> {
    try {
      return await this.#ctx.plugins.getApp(slug, version);
    } catch (err) {
      this.#ctx.log.debug({ err, slug }, 'app plugin not available');
      return null;
    }
  }

  async #row(orgId: Id, slug: string): Promise<IntegrationRow | null> {
    const [row] = await this.#ctx.db<IntegrationRow[]>`
      SELECT org_id, slug, enabled, settings, secrets, updated_at FROM automation_integrations WHERE org_id = ${orgId} AND slug = ${slug}`;
    return row ?? null;
  }

  /** Sealed secrets of a row; an unreadable or unexpected value reads as "not configured". */
  #secrets(row: IntegrationRow | null): Record<string, string> {
    if (!row?.secrets) return {};
    const opened = this.#box.open(row.secrets, sealedSecretsSchema);
    if (opened.ok) return opened.value;
    // `unreadable` is expected after SESSION_SECRET rotation; the other reasons point at a bug
    const level = opened.reason === 'unreadable' ? 'debug' : 'warn';
    this.#ctx.log[level]({ slug: row.slug, reason: opened.reason }, 'stored integration secrets cannot be read; treating them as not configured');
    return {};
  }

  /**
   * Project mapping derived from core data. GitHub (PLQ-451, D36): every repository of the org's
   * projects with a GitHub name, primary repositories first (so a project resolves to its primary
   * one). Sentry (PLQ-457): every repository with a Sentry project, then the project-level
   * `projects.settings.sentryProject` for Sentry projects no repository names.
   */
  async #coreMapping(orgId: Id, slug: string): Promise<JsonObject[]> {
    const m = CORE_PROJECT_KEYS[slug];
    if (!m) return [];
    const repos = await this.#ctx.identity.listOrgRepos(orgId);
    const primaryFirst = [...repos].sort((a, b) => Number(b.primary) - Number(a.primary));
    if (slug === 'github') {
      return primaryFirst.filter((r) => r.githubRepo).map((r) => ({ projectId: r.projectId, repoId: r.id, [m.valueKey]: r.githubRepo! }));
    }
    const fromRepos = primaryFirst.filter((r) => r.sentryProject).map((r) => ({ projectId: r.projectId, repoId: r.id, [m.valueKey]: r.sentryProject! }));
    const named = new Set(fromRepos.map((e) => String(e[m.valueKey]).toLowerCase()));
    const rows = await this.#ctx.db<{ id: Id; value: string }[]>`
      SELECT id, settings ->> ${m.settingsKey} AS value FROM projects
      WHERE org_id = ${orgId} AND archived_at IS NULL AND coalesce(settings ->> ${m.settingsKey}, '') <> ''
      ORDER BY created_at`;
    const fromSettings = rows.filter((r) => !named.has(r.value.trim().toLowerCase())).map((r) => ({ projectId: r.id, [m.valueKey]: r.value.trim() }));
    return [...fromRepos, ...fromSettings];
  }

  /**
   * Merge explicit mapping entries with the ones derived from core data (explicit wins). An
   * explicit entry hides the derived ones for the same external name (GitHub repository, Sentry
   * project). Since PLQ-599 explicit Sentry entries are only older rows nobody can add any more
   * (Settings → Integrations shows them read-only); `withProject` applies the same order.
   */
  async #withMapping(orgId: Id, slug: string, settings: JsonObject): Promise<JsonObject> {
    const m = CORE_PROJECT_KEYS[slug];
    if (!m) return settings;
    const explicit = Array.isArray(settings[m.mappingKey]) ? (settings[m.mappingKey] as JsonObject[]) : [];
    const keyOf = (e: JsonObject) => String(e[m.valueKey] ?? '').toLowerCase();
    const known = new Set(explicit.map(keyOf));
    const derived = (await this.#coreMapping(orgId, slug)).filter((d) => !known.has(keyOf(d)));
    return { ...settings, [m.mappingKey]: [...explicit, ...derived] };
  }

  /**
   * Merged raw settings (secrets decrypted) + whether the integration is enabled.
   * null = never configured in this org.
   */
  async rawSettings(orgId: Id, slug: string): Promise<{ enabled: boolean; settings: JsonObject; source: 'marketplace' | 'automations'; version: string | null; updatedAt: string | null } | null> {
    const row = await this.#row(orgId, slug);
    const marketplace = this.#marketplace();
    if (marketplace) {
      try {
        const item = await marketplace.getInstalledItem({ orgId, kind: 'app', slug });
        if (item) {
          const settings = (await marketplace.getAppSettings({ orgId, slug })) ?? {};
          return {
            enabled: item.installation.enabled,
            settings: { ...(row?.settings ?? {}), ...settings },
            source: 'marketplace',
            version: item.installation.version,
            updatedAt: item.installation.updatedAt ?? row?.updatedAt ?? null,
          };
        }
      } catch (err) {
        this.#ctx.log.warn({ err, slug, orgId }, 'marketplace settings unavailable');
      }
    }
    if (!row) return null;
    return { enabled: row.enabled, settings: { ...row.settings, ...this.#secrets(row) }, source: 'automations', version: null, updatedAt: row.updatedAt };
  }

  /** PLQ-637: an installed app built into the server (manifest `app.builtin`, no plugin code) */
  async #isBuiltinApp(orgId: Id, slug: string): Promise<boolean> {
    const manifest = (await this.#marketplace()?.getInstalledItem({ orgId, kind: 'app', slug }))?.manifest;
    const app = manifest?.['app'];
    return typeof app === 'object' && app !== null && !Array.isArray(app) && app['builtin'] === true;
  }

  /** name/description/icon of an installed app whose plugin is not on this server */
  async #installedMeta(orgId: Id, slug: string): Promise<{ name?: string | undefined; description?: string | undefined; icon?: string | null | undefined }> {
    try {
      const manifest = (await this.#marketplace()?.getInstalledItem({ orgId, kind: 'app', slug }))?.manifest;
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
      return manifest ? { name: str(manifest['name']), description: str(manifest['description']), icon: str(manifest['icon']) ?? null } : {};
    } catch {
      return {};
    }
  }

  #fields(plugin: AppPlugin | null, manifest: AppManifest | undefined): SettingsField[] {
    return plugin?.settingsFields ?? manifest?.app.settings ?? [];
  }

  async summary(orgId: Id, slug: string): Promise<IntegrationSummary> {
    const app = this.availableApps().find((a) => a.slug === slug);
    const raw = await this.rawSettings(orgId, slug);
    const plugin = app ? await this.#plugin(slug, raw?.version ?? undefined) : null;
    const fields = this.#fields(plugin, app?.manifest);
    const secretKeys = new Set(fields.filter((f) => f.type === 'secret').map((f) => f.key));
    let configured = false;
    if (plugin && raw) configured = plugin.settingsSchema.safeParse(await this.#withMapping(orgId, slug, raw.settings)).success;
    const publicSettings: JsonObject = {};
    for (const [k, v] of Object.entries(raw?.settings ?? {})) if (!secretKeys.has(k)) publicSettings[k] = v;
    const delivery = await this.delivery(orgId, slug, plugin, raw?.settings ?? {}, secretKeys);
    const meta = app ? { name: app.manifest.name, description: app.manifest.description, icon: app.manifest.icon ?? null } : await this.#installedMeta(orgId, slug);
    return {
      delivery,
      slug,
      name: meta.name ?? slug.charAt(0).toUpperCase() + slug.slice(1),
      description: meta.description ?? '',
      version: raw?.version ?? app?.version ?? null,
      icon: meta.icon ?? null,
      available: !!plugin,
      configured,
      enabled: raw?.enabled ?? false,
      settings: publicSettings,
      secrets: Object.fromEntries([...secretKeys].map((k) => [k, isSet(raw?.settings[k])])),
      fields: fields.map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required,
        ...(f.help !== undefined ? { help: f.help } : {}),
        ...(f.placeholder !== undefined ? { placeholder: f.placeholder } : {}),
        ...(f.options !== undefined ? { options: f.options } : {}),
      })),
      webhookUrl: this.webhookUrl(slug, orgId),
      webhookEvents: app?.manifest.app.webhooks ?? [],
      tools: app?.manifest.app.tools ?? [],
      actions: app?.manifest.app.actions ?? [],
      updatedAt: raw?.updatedAt ?? null,
    };
  }

  /** How events of the app reach Hive5: webhook deliveries, polling, both, or nothing yet. */
  async delivery(orgId: Id, slug: string, plugin: AppPlugin | null, settings: JsonObject, secretKeys: Set<string>): Promise<IntegrationDelivery> {
    const pollers = pollersOf(plugin);
    const rows = this.#pollers ? await this.#pollers.listForIntegration(orgId, slug) : [];
    const activity = this.#seen ? await this.#seen.webhookActivity(orgId, slug) : null;
    const defaults = Object.values(pollers).map((p) => p.defaultIntervalSeconds);
    const defaultIntervalSeconds = clampInterval(defaults.length ? Math.min(...defaults) : DEFAULT_POLL_INTERVAL_SECONDS);
    const enabledRows = rows.filter((r) => r.enabled && pollers[r.poller]);
    const intervalSeconds = enabledRows[0]?.intervalSeconds ?? rows[0]?.intervalSeconds ?? defaultIntervalSeconds;
    const webhookConfigured = [...secretKeys].some((k) => /webhook/i.test(k) && isSet(settings[k]));
    const polling = enabledRows.length > 0;
    const webhook = webhookConfigured || !!activity?.lastWebhookAt;
    return {
      mode: webhook && polling ? 'webhook+polling' : webhook ? 'webhook' : polling ? 'polling' : 'none',
      webhook: { configured: webhookConfigured, lastAt: activity?.lastWebhookAt ?? null, lastEvent: activity?.lastWebhookEvent ?? null, count: activity?.webhookCount ?? 0 },
      polling: {
        supported: Object.keys(pollers).length > 0,
        enabled: polling,
        intervalSeconds,
        defaultIntervalSeconds,
        pollers: Object.entries(pollers).map(([id, def]) =>
          toPollerStatus(
            rows.find((r) => r.poller === id),
            id,
            def,
            intervalSeconds,
          ),
        ),
      },
    };
  }

  /** Turn integration-wide polling on/off (every poller of the app) and set its interval. */
  async setPolling(orgId: Id, slug: string, input: { enabled: boolean; intervalSeconds?: number | undefined }, userId: Id): Promise<IntegrationSummary> {
    if (!this.#pollers) throw badRequest(sm('pollingUnavailable'));
    const raw = await this.rawSettings(orgId, slug);
    const plugin = await this.#plugin(slug, raw?.version ?? undefined);
    if (!plugin) throw notFound(sm('integrationNotAvailable', { slug }));
    const pollers = pollersOf(plugin);
    if (input.enabled && Object.keys(pollers).length === 0) {
      throw badRequest(sm('installedVersionAppDoesNotSupport', { name: plugin.name }));
    }
    const current = await this.#pollers.listForIntegration(orgId, slug);
    for (const [id, def] of Object.entries(pollers)) {
      const intervalSeconds = clampInterval(input.intervalSeconds ?? current.find((r) => r.poller === id)?.intervalSeconds ?? def.defaultIntervalSeconds);
      await this.#pollers.upsertIntegration({ orgId, source: slug, poller: id, enabled: input.enabled, intervalSeconds });
    }
    for (const row of current) {
      if (!pollers[row.poller] && row.enabled) await this.#pollers.upsertIntegration({ orgId, source: slug, poller: row.poller, enabled: false, intervalSeconds: row.intervalSeconds });
    }
    await this.#ctx.audit({
      orgId,
      actor: { kind: 'user', id: userId },
      action: 'automations.integration.polling',
      target: slug,
      data: { enabled: input.enabled, intervalSeconds: input.intervalSeconds ?? null },
    });
    return this.summary(orgId, slug);
  }

  /**
   * Integrations of the org (Settings → Integrations): apps installed from the Marketplace, plus
   * settings saved without it (no marketplace module, or legacy rows holding their own secrets).
   * Apps that merely exist in plugins/ are not listed; they are installed from the Marketplace.
   * An installed app whose plugin is missing stays listed (`available: false`) so its config is
   * not silently hidden.
   */
  async list(orgId: Id): Promise<IntegrationSummary[]> {
    const slugs = new Set<string>();
    const installed = new Map<string, { enabled: boolean; version: string }>();
    const marketplace = this.#marketplace();
    if (marketplace) {
      try {
        for (const i of await marketplace.getInstalled({ orgId, kind: 'app' })) {
          // PLQ-637: a built-in app (e.g. Tailscale) has its own settings panel, not an integration card
          if (await this.#isBuiltinApp(orgId, i.slug)) continue;
          slugs.add(i.slug);
          installed.set(i.slug, { enabled: i.enabled, version: i.version });
        }
      } catch (err) {
        this.#ctx.log.warn({ err, orgId }, 'marketplace installations unavailable');
      }
    }
    const rows = await this.#ctx.db<{ slug: string; hasSecrets: boolean }[]>`
      SELECT slug, secrets IS NOT NULL AS has_secrets FROM automation_integrations WHERE org_id = ${orgId}`;
    for (const r of rows) if (!marketplace || r.hasSecrets) slugs.add(r.slug);
    return Promise.all(
      [...slugs].sort().map(async (slug) => {
        const summary = await this.summary(orgId, slug);
        // the marketplace cannot resolve an item whose plugin is gone; the installation row still knows its state
        const inst = installed.get(slug);
        return inst && !summary.available ? { ...summary, enabled: inst.enabled, version: summary.version ?? inst.version } : summary;
      }),
    );
  }

  /**
   * Save settings. Secret fields: non-empty string = set, '' or null = clear, omitted = keep.
   * Other keys: value = set, null = remove. Keys the manifest does not declare (project
   * mappings) always live in the automations table.
   */
  async save(orgId: Id, slug: string, input: { enabled?: boolean | undefined; settings?: Record<string, unknown> | undefined }, userId: Id): Promise<IntegrationSummary> {
    const plugin = await this.#plugin(slug);
    if (!plugin) throw notFound(sm('integrationNotAvailable', { slug }));
    const fields = plugin.settingsFields;
    const fieldKeys = new Set(fields.map((f) => f.key));
    const secretKeys = new Set(fields.filter((f) => f.type === 'secret').map((f) => f.key));
    const current = (await this.rawSettings(orgId, slug))?.settings ?? {};
    const row = await this.#row(orgId, slug);
    if (slug === 'sentry' && input.settings && input.settings['projects'] !== undefined) await this.#checkSentryMappingPatch(orgId, input.settings['projects']);

    // apply the patch on a copy to validate the result before writing anything
    const next: Record<string, unknown> = { ...current };
    const fieldPatch: Record<string, Json | undefined> = {};
    const extras: Record<string, unknown> = { ...(row?.settings ?? {}) };
    for (const [key, value] of Object.entries(input.settings ?? {})) {
      if (value === undefined) continue;
      if (secretKeys.has(key) && value !== null && typeof value !== 'string') throw badRequest(sm('fieldMustText', { key }));
      const clean = typeof value === 'string' ? value.trim() : value;
      if (clean === null || clean === '') delete next[key];
      else next[key] = clean;
      if (fieldKeys.has(key)) fieldPatch[key] = clean as Json;
      else if (clean === null) delete extras[key];
      else extras[key] = clean;
    }
    const enabled = input.enabled ?? (await this.rawSettings(orgId, slug))?.enabled ?? true;
    const parsed = plugin.settingsSchema.safeParse(await this.#withMapping(orgId, slug, next as JsonObject));
    if (!parsed.success && enabled) throw badRequest(sm('invalidIntegrationSettings'), zodIssues(parsed.error));

    const marketplace = this.#marketplace();
    const db = this.#ctx.db;
    if (marketplace) {
      const installed = await marketplace.getInstalledItem({ orgId, kind: 'app', slug });
      if (!installed) {
        try {
          await marketplace.install({ orgId, kind: 'app', slug, actingUserId: userId });
        } catch (err) {
          throw badRequest(sm('couldNotInstallApp', { name: plugin.name, error: (err as Error).message }));
        }
      }
      if (Object.keys(fieldPatch).length) await marketplace.updateSettings({ orgId, kind: 'app', slug, patch: fieldPatch, actingUserId: userId });
      if (input.enabled !== undefined) {
        await marketplace.setEnabled({ orgId, kind: 'app', slug, enabled: input.enabled, actingUserId: userId });
      }
      // only non-declared extras (mappings) are stored here; no secrets
      const onlyExtras = Object.fromEntries(Object.entries(extras).filter(([k]) => !fieldKeys.has(k)));
      await db`
        INSERT INTO automation_integrations (org_id, slug, enabled, settings, secrets, updated_by)
        VALUES (${orgId}, ${slug}, ${enabled}, ${db.json(onlyExtras as never)}, NULL, ${userId})
        ON CONFLICT (org_id, slug) DO UPDATE SET enabled = EXCLUDED.enabled, settings = EXCLUDED.settings, secrets = NULL, updated_by = EXCLUDED.updated_by`;
    } else {
      const publicSettings: Record<string, unknown> = {};
      const secrets: Record<string, string> = {};
      for (const [k, v] of Object.entries(next)) {
        if (secretKeys.has(k)) secrets[k] = String(v);
        else publicSettings[k] = v;
      }
      const sealed = Object.keys(secrets).length ? this.#box.seal(secrets) : null;
      await db`
        INSERT INTO automation_integrations (org_id, slug, enabled, settings, secrets, updated_by)
        VALUES (${orgId}, ${slug}, ${enabled}, ${db.json(publicSettings as never)}, ${sealed}, ${userId})
        ON CONFLICT (org_id, slug) DO UPDATE SET enabled = EXCLUDED.enabled, settings = EXCLUDED.settings,
          secrets = EXCLUDED.secrets, updated_by = EXCLUDED.updated_by`;
    }
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'automations.integration.saved', target: slug, data: { enabled, keys: Object.keys(input.settings ?? {}) } });
    return this.summary(orgId, slug);
  }

  /** Disconnect: disable the app (marketplace) and drop locally stored settings. */
  async remove(orgId: Id, slug: string, userId: Id): Promise<void> {
    const marketplace = this.#marketplace();
    if (marketplace && (await marketplace.getInstalledItem({ orgId, kind: 'app', slug }))) {
      await marketplace.setEnabled({ orgId, kind: 'app', slug, enabled: false, actingUserId: userId });
    }
    await this.#ctx.db`DELETE FROM automation_integrations WHERE org_id = ${orgId} AND slug = ${slug}`;
    await this.#ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'automations.integration.removed', target: slug });
  }

  /** AppContext for an enabled, valid integration (or null). */
  async load(orgId: Id, slug: string): Promise<LoadedIntegration | null> {
    const raw = await this.rawSettings(orgId, slug);
    if (!raw || !raw.enabled) return null;
    const plugin = await this.#plugin(slug, raw.version ?? undefined);
    if (!plugin) return null;
    const parsed = plugin.settingsSchema.safeParse(await this.#withMapping(orgId, slug, raw.settings));
    if (!parsed.success) {
      this.#ctx.log.debug({ slug, orgId, issues: zodIssues(parsed.error) }, 'integration settings invalid');
      return null;
    }
    const secretKeys = this.#fields(plugin, this.availableApps().find((a) => a.slug === slug)?.manifest)
      .filter((f) => f.type === 'secret')
      .map((f) => f.key);
    return { slug, plugin, ctx: this.#appContext(orgId, slug, parsed.data as JsonObject), secretKeys };
  }

  #appContext(orgId: Id, slug: string, settings: JsonObject): AppContext {
    return {
      orgId,
      settings,
      log: this.#ctx.log.child({ app: slug, orgId }),
      kv: createPluginKv(this.#ctx.db, slug, orgId),
      fetch: (...args) => this.fetchImpl(...args),
      emit: (event, payload) => this.#emit(orgId, slug, event, payload),
    };
  }

  /** Test the connection with the stored settings, or with unsaved `draft` values merged on top. */
  async test(orgId: Id, slug: string, draft?: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
    const plugin = await this.#plugin(slug);
    if (!plugin) throw notFound(sm('integrationNotAvailable', { slug }));
    const merged: Record<string, unknown> = { ...((await this.rawSettings(orgId, slug))?.settings ?? {}) };
    for (const [k, v] of Object.entries(draft ?? {})) if (isSet(v)) merged[k] = typeof v === 'string' ? v.trim() : v;
    const parsed = plugin.settingsSchema.safeParse(await this.#withMapping(orgId, slug, merged as JsonObject));
    if (!parsed.success)
      return {
        ok: false,
        message: `Complete the settings: ${zodIssues(parsed.error)
          .map((i) => i.path || i.message)
          .join(', ')}`,
      };
    if (!plugin.testConnection) return { ok: true, message: 'The settings are valid (the integration has no connection test)' };
    try {
      return await plugin.testConnection(this.#appContext(orgId, slug, parsed.data as JsonObject));
    } catch (err) {
      return { ok: false, message: (err as Error).message };
    }
  }

  /** Configured & enabled integrations of an org. */
  async loadAll(orgId: Id, slugs?: string[]): Promise<LoadedIntegration[]> {
    const wanted = slugs ?? this.availableApps().map((a) => a.slug);
    const loaded = await Promise.all(wanted.map((s) => this.load(orgId, s)));
    return loaded.filter((l): l is LoadedIntegration => l !== null);
  }

  /** Agent tools of configured apps. Handler errors are returned as `isError` results. */
  async tools(orgId: Id, slugs?: string[]): Promise<ToolDefinition[]> {
    const out: ToolDefinition[] = [];
    for (const { plugin, ctx, slug } of await this.loadAll(orgId, slugs)) {
      for (const tool of plugin.tools?.(ctx) ?? []) {
        out.push({
          ...tool,
          handler: async (input, callCtx) => {
            try {
              return await tool.handler(input, callCtx);
            } catch (err) {
              ctx.log.warn({ err, tool: tool.name }, 'tool failed');
              return { content: `Error of the tool ${tool.name} (${slug}): ${(err as Error).message}`, isError: true };
            }
          },
        });
      }
    }
    return out;
  }

  async listActions(orgId: Id): Promise<{ action: string; app: string; description: string }[]> {
    const out: { action: string; app: string; description: string }[] = [];
    for (const { plugin, slug } of await this.loadAll(orgId)) {
      for (const [action, def] of Object.entries(plugin.actions ?? {})) out.push({ action, app: slug, description: def.description });
    }
    return out;
  }

  /** Did the workflow action attempt with this idempotency key already happen? (plugin `actionChecks`) */
  async checkAction(orgId: Id, action: string, input: JsonObject, idempotencyKey: string): Promise<ActionCheckResult> {
    const slug = action.split('.')[0] ?? '';
    const loaded = await this.load(orgId, slug);
    if (!loaded) return { status: 'unknown', reason: `Integration "${slug}" is not configured` };
    const checks = (loaded.plugin as AppPlugin & { actionChecks?: Record<string, { check(ctx: AppContext, input: Record<string, unknown>, key: string): Promise<ActionCheckResult> }> }).actionChecks;
    const check = checks?.[action];
    if (!check) return { status: 'unknown', reason: `The installed version of the app "${slug}" cannot check whether the action ${action} was done (update it in the Marketplace)` };
    try {
      return await check.check(loaded.ctx, input, idempotencyKey);
    } catch (err) {
      return { status: 'unknown', reason: `Could not check the effect of the action ${action}: ${(err as Error).message}` };
    }
  }

  async runAction(orgId: Id, action: string, input: JsonObject): Promise<JsonObject> {
    const slug = action.split('.')[0] ?? '';
    const loaded = await this.load(orgId, slug);
    if (!loaded) throw badRequest(sm('integrationNotConfigured', { slug }));
    const def = loaded.plugin.actions?.[action];
    if (!def) throw notFound(sm('unknownAction', { action }));
    const parsed = def.inputSchema.safeParse(input);
    if (!parsed.success) throw badRequest(sm('invalidParametersAction', { action }), zodIssues(parsed.error));
    return def.run(loaded.ctx, parsed.data);
  }

  /**
   * Verify and parse an incoming webhook. The signature identifies the org: with `?org=` only that
   * org is tried, otherwise every org (a Hive5 server usually hosts one or a few).
   */
  async receiveWebhook(slug: string, req: WebhookRequest, orgHint?: string): Promise<{ orgId: Id; events: WebhookEvent[] } | 'unknown_app' | 'unauthorized'> {
    const plugin = await this.#plugin(slug);
    if (!plugin?.webhook) return 'unknown_app';
    let candidates: Id[];
    if (orgHint) candidates = UUID_RE.test(orgHint) ? [orgHint] : [];
    else candidates = (await this.#ctx.db<{ id: Id }[]>`SELECT id FROM orgs ORDER BY created_at LIMIT 100`).map((r) => r.id);
    for (const orgId of candidates) {
      const loaded = await this.load(orgId, slug);
      if (!loaded?.plugin.webhook) continue;
      let ok = false;
      try {
        ok = await loaded.plugin.webhook.verify(loaded.ctx, req);
      } catch (err) {
        loaded.ctx.log.warn({ err }, 'webhook verify failed');
      }
      if (!ok) continue;
      const events = await loaded.plugin.webhook.handle(loaded.ctx, req);
      const enriched = await Promise.all(events.map(async (e) => ({ event: e.event, payload: await this.withProject(orgId, slug, e.payload) })));
      return { orgId, events: enriched };
    }
    return 'unauthorized';
  }

  /**
   * Older explicit Sentry rows (`automation_integrations.settings.projects`) that migration 616
   * could not move into Projects. Read-only since PLQ-599: they can only be removed.
   */
  async #legacySentryRows(orgId: Id): Promise<{ projectId: string; sentryProject: string }[]> {
    const raw = (await this.#row(orgId, 'sentry'))?.settings['projects'];
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((e) => {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return [];
      const projectId = e['projectId'];
      const sentryProject = e['sentryProject'];
      return typeof projectId === 'string' && typeof sentryProject === 'string' && sentryProject.trim() ? [{ projectId, sentryProject: sentryProject.trim() }] : [];
    });
  }

  /**
   * PLQ-599 (PLQ-596 c1): a `projects` patch for Sentry may only remove older rows. The mapping is
   * set in Projects (repository, then project), never here.
   */
  async #checkSentryMappingPatch(orgId: Id, value: unknown): Promise<void> {
    if (value === null) return;
    const current = await this.#legacySentryRows(orgId);
    const known = new Set(current.map((r) => `${r.projectId}:${r.sentryProject.toLowerCase()}`));
    const ok =
      Array.isArray(value) &&
      value.every((e) => {
        if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
        const r = e as Record<string, unknown>;
        return typeof r['projectId'] === 'string' && typeof r['sentryProject'] === 'string' && known.has(`${r['projectId']}:${r['sentryProject'].trim().toLowerCase()}`);
      });
    if (!ok) throw badRequest(sm('sentryMappingInProjects'));
  }

  /**
   * Fill `projectId` and `repoId` from core data (PLQ-451, PLQ-457, D36): the payload's GitHub
   * `repo` or Sentry `sentryProject` names a project repository, and the repository decides the
   * project. GitHub: when the plugin already set `projectId`, a repository of that project wins;
   * a repository of another project never overrides the plugin's project, the payload then only
   * keeps the plugin's `projectId`. Sentry (PLQ-599) has one order, the one the project dialog
   * describes: an older explicit row for that Sentry project (if one is left), then a repository
   * with that Sentry project (primary first), then a project with that project-level Sentry
   * project. The plugin's own `projectId` is not used for Sentry. A `repoId` the plugin sent is
   * never trusted: it is recomputed here.
   */
  async withProject(orgId: Id, slug: string, payload: JsonObject): Promise<JsonObject> {
    const mapping = CORE_PROJECT_KEYS[slug];
    const base: JsonObject = { ...payload };
    delete base['repoId'];
    if (!mapping) return base;
    const value = payload[mapping.payloadKey];
    if (slug === 'sentry') {
      delete base['projectId'];
      if (typeof value !== 'string' || !value.trim()) return base;
      return this.#withSentryProject(orgId, base, value.trim());
    }
    const given = typeof payload['projectId'] === 'string' && payload['projectId'] ? payload['projectId'] : null;
    if (typeof value !== 'string' || !value.trim()) return base;
    const repos = await this.#ctx.identity.findReposByGithub(orgId, value.trim());
    const repo = given ? repos.find((r) => r.projectId === given) : repos[0];
    return repo ? { ...base, projectId: repo.projectId, repoId: repo.id } : base;
  }

  async #withSentryProject(orgId: Id, base: JsonObject, sentryProject: string): Promise<JsonObject> {
    const legacy = (await this.#legacySentryRows(orgId)).find((r) => r.sentryProject.toLowerCase() === sentryProject.toLowerCase())?.projectId ?? null;
    const repos = await this.#ctx.identity.findReposBySentry(orgId, sentryProject);
    const repo = legacy ? repos.find((r) => r.projectId === legacy) : repos[0];
    if (repo) return { ...base, projectId: repo.projectId, repoId: repo.id };
    if (legacy) return { ...base, projectId: legacy };
    const [row] = await this.#ctx.db<{ id: Id }[]>`
      SELECT id FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL AND lower(btrim(settings ->> 'sentryProject')) = lower(${sentryProject})
      ORDER BY created_at LIMIT 1`;
    return row ? { ...base, projectId: row.id } : base;
  }
}
