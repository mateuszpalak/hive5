import type { Id, Json, JsonObject } from '@hive/contracts';
import { badRequest, notFound, type ModuleContext, sm } from '../../../sdk.ts';
import type { JsonSecretBox } from '../crypto.ts';
import type { IntegrationSummary } from '../types.ts';
import type { ProjectMapping } from './mapping.ts';
import { zodIssues, type IntegrationStore } from './store.ts';

export function createIntegrationEditor(
  ctx: ModuleContext,
  box: JsonSecretBox,
  store: IntegrationStore,
  mapping: Pick<ProjectMapping, 'withMapping' | 'checkSentryMappingPatch'>,
  summary: (orgId: Id, slug: string) => Promise<IntegrationSummary>,
) {
  async function save(orgId: Id, slug: string, input: { enabled?: boolean | undefined; settings?: Record<string, unknown> | undefined }, userId: Id): Promise<IntegrationSummary> {
    const plugin = await store.plugin(slug);
    if (!plugin) throw notFound(sm('integrationNotAvailable', { slug }));
    const fields = plugin.settingsFields;
    const fieldKeys = new Set(fields.map((f) => f.key));
    const secretKeys = new Set(fields.filter((f) => f.type === 'secret').map((f) => f.key));
    const current = (await store.rawSettings(orgId, slug))?.settings ?? {};
    const row = await store.row(orgId, slug);
    if (slug === 'sentry' && input.settings && input.settings['projects'] !== undefined) await mapping.checkSentryMappingPatch(orgId, input.settings['projects']);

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
    const enabled = input.enabled ?? (await store.rawSettings(orgId, slug))?.enabled ?? true;
    const parsed = plugin.settingsSchema.safeParse(await mapping.withMapping(orgId, slug, next as JsonObject));
    if (!parsed.success && enabled) throw badRequest(sm('invalidIntegrationSettings'), zodIssues(parsed.error));

    const marketplace = store.marketplace();
    const db = ctx.db;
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
      const sealed = Object.keys(secrets).length ? box.seal(secrets) : null;
      await db`
        INSERT INTO automation_integrations (org_id, slug, enabled, settings, secrets, updated_by)
        VALUES (${orgId}, ${slug}, ${enabled}, ${db.json(publicSettings as never)}, ${sealed}, ${userId})
        ON CONFLICT (org_id, slug) DO UPDATE SET enabled = EXCLUDED.enabled, settings = EXCLUDED.settings,
          secrets = EXCLUDED.secrets, updated_by = EXCLUDED.updated_by`;
    }
    await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'automations.integration.saved', target: slug, data: { enabled, keys: Object.keys(input.settings ?? {}) } });
    return summary(orgId, slug);
  }

  async function remove(orgId: Id, slug: string, userId: Id): Promise<void> {
    const marketplace = store.marketplace();
    if (marketplace && (await marketplace.getInstalledItem({ orgId, kind: 'app', slug }))) {
      await marketplace.setEnabled({ orgId, kind: 'app', slug, enabled: false, actingUserId: userId });
    }
    await ctx.db`DELETE FROM automation_integrations WHERE org_id = ${orgId} AND slug = ${slug}`;
    await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'automations.integration.removed', target: slug });
  }

  return { save, remove };
}
