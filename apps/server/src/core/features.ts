import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  FEATURE_PLATFORMS,
  previewFeaturesFileSchema,
  resolveFeature,
  updateOrgFeatureBodySchema,
  updateUserFeatureBodySchema,
  type FeaturePlatform,
  type FeaturesResponse,
  type FeaturesService,
  type Id,
  type PreviewFeatureDescriptor,
  type PreviewFeatureState,
  sm,
} from '@hive/contracts';
import type { AuthApi } from './auth/guards.ts';
import type { EventBus } from './bus.ts';
import { REPO_ROOT } from './config.ts';
import type { Db } from './db.ts';
import { notFound } from './errors.ts';
import type { Identity } from './identity.ts';
import type { Logger } from './logger.ts';
import { writeAudit } from './audit.ts';

/**
 * PLAN §15.1 p.7. Preview features: descriptors from `preview-features.json` (repo root), per-org
 * server flags (`org_feature_flags`, admin) and per-user toggles (`UserSettings.previewFeatures`).
 *
 *   GET    /api/features[?platform=web|desktop|mobile]   effective state for the signed-in person
 *   PUT    /api/me/features/:featureId                   { enabled: boolean | null } own toggle
 *   PUT    /api/orgs/:orgId/features/:featureId          { enabled: boolean | null } org flag (admin)
 */

export const PREVIEW_FEATURES_FILE = join(REPO_ROOT, 'preview-features.json');

/** Read and validate the descriptor file; a missing file means no preview features. */
export function loadPreviewFeatures(path = PREVIEW_FEATURES_FILE, log?: Logger): PreviewFeatureDescriptor[] {
  if (!existsSync(path)) {
    log?.warn({ path }, 'preview-features.json not found; no preview features');
    return [];
  }
  return previewFeaturesFileSchema.parse(JSON.parse(readFileSync(path, 'utf8'))).features;
}

export interface FeaturesDeps {
  db: Db;
  identity: Identity;
  descriptors: PreviewFeatureDescriptor[];
}

export function createFeaturesService({ db, identity, descriptors }: FeaturesDeps): FeaturesService & {
  states(orgId: Id, userId: Id, platform?: FeaturePlatform): Promise<PreviewFeatureState[]>;
} {
  const byId = new Map(descriptors.map((d) => [d.id, d]));

  async function orgFlags(orgId: Id): Promise<Map<string, boolean>> {
    const rows = await db<{ featureId: string; enabled: boolean }[]>`SELECT feature_id, enabled FROM org_feature_flags WHERE org_id = ${orgId}`;
    return new Map(rows.map((r) => [r.featureId, r.enabled]));
  }

  async function userToggles(userId: Id): Promise<Record<string, boolean>> {
    const settings = await identity.getSettings(userId);
    const raw = settings.previewFeatures;
    if (!raw || typeof raw !== 'object') return {};
    return Object.fromEntries(Object.entries(raw).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'));
  }

  async function states(orgId: Id, userId: Id, platform?: FeaturePlatform): Promise<PreviewFeatureState[]> {
    const [flags, toggles] = await Promise.all([orgFlags(orgId), userToggles(userId)]);
    return descriptors.map((d) => resolveFeature(d, { orgEnabled: flags.get(d.id) ?? null, userEnabled: toggles[d.id] ?? null, ...(platform ? { platform } : {}) }));
  }

  return {
    list: () => [...descriptors],
    states,
    async isEnabled(featureId, ctx) {
      if (!byId.has(featureId)) return false;
      return (await states(ctx.orgId, ctx.userId)).find((s) => s.id === featureId)?.enabled ?? false;
    },
    async isOrgEnabled(featureId, orgId) {
      if (!byId.has(featureId)) return false;
      return (await orgFlags(orgId)).get(featureId) ?? true;
    },
  };
}

export async function registerFeatureRoutes(
  app: FastifyInstance,
  deps: { db: Db; auth: AuthApi; identity: Identity; bus: EventBus; service: ReturnType<typeof createFeaturesService> },
): Promise<void> {
  const { db, auth, identity, bus, service } = deps;
  const featureParam = z.object({ featureId: z.string().min(1).max(64) });
  const known = (id: string) => {
    if (!service.list().some((d) => d.id === id)) throw notFound(sm('unknownFeature'));
  };

  app.get('/api/features', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<FeaturesResponse> => {
    const { platform } = z.object({ platform: z.enum(FEATURE_PLATFORMS).optional() }).parse(req.query);
    return { features: await service.states(auth.org(req).id, auth.user(req).id, platform) };
  });

  app.put('/api/me/features/:featureId', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<FeaturesResponse> => {
    const { featureId } = featureParam.parse(req.params);
    known(featureId);
    const { enabled } = updateUserFeatureBodySchema.parse(req.body);
    const user = auth.user(req);
    const current = (await identity.getSettings(user.id)).previewFeatures ?? {};
    const next: Record<string, boolean> = { ...current };
    if (enabled === null) delete next[featureId];
    else next[featureId] = enabled;
    // settings are shallow-merged: replace the whole map
    const settings = await identity.updateSettings(user.id, { previewFeatures: next });
    await bus.emit('user.settings.changed', { userId: user.id, settings }, { audience: { users: [user.id] } });
    return { features: await service.states(auth.org(req).id, user.id) };
  });

  app.put('/api/orgs/:orgId/features/:featureId', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<FeaturesResponse> => {
    const { featureId } = featureParam.parse(req.params);
    known(featureId);
    const { enabled } = updateOrgFeatureBodySchema.parse(req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    if (enabled === null) {
      await db`DELETE FROM org_feature_flags WHERE org_id = ${org.id} AND feature_id = ${featureId}`;
    } else {
      await db`
        INSERT INTO org_feature_flags (org_id, feature_id, enabled, updated_by) VALUES (${org.id}, ${featureId}, ${enabled}, ${user.id})
        ON CONFLICT (org_id, feature_id) DO UPDATE SET enabled = EXCLUDED.enabled, updated_by = EXCLUDED.updated_by, updated_at = now()`;
    }
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'org.feature.flag', target: featureId, data: { enabled }, ip: req.ip });
    await bus.emit('features.changed', { orgId: org.id, featureId, enabled: enabled ?? true }, { audience: { org: org.id } });
    return { features: await service.states(org.id, user.id) };
  });
}
