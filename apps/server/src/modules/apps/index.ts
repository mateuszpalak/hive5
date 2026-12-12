import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { createAppsService } from './service.ts';
import { registerWebhookRoutes } from './webhooks.ts';

export const manifest = { id: 'apps', optional: false, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  const apps = createAppsService(ctx);
  ctx.services.provide('apps', apps);
  registerWebhookRoutes(ctx, apps);

  ctx.onProjectDelete(async (tx, project) => {
    await tx`
      UPDATE automation_integrations
      SET settings = jsonb_set(settings, '{projects}', (
        SELECT coalesce(jsonb_agg(e ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(settings -> 'projects') WITH ORDINALITY AS x(e, n)
        WHERE e ->> 'projectId' IS DISTINCT FROM ${project.id}::text))
      WHERE org_id = ${project.orgId} AND jsonb_typeof(settings -> 'projects') = 'array'`;
  });
}
