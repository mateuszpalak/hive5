import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';
import type { ExternalWorkspaceSource } from './runners.ts';

/**
 * PLAN §15.1 p.7: preview features. Descriptors live in `preview-features.json` at the repo root;
 * every person turns them on/off for themselves (Ustawienia → Eksperymentalne, stored in
 * `UserSettings.previewFeatures`), and an org admin can switch a feature off for the whole org
 * (server flag, table `org_feature_flags`).
 *
 * Effective state = platform supported AND org allows it AND (user toggle ?? descriptor default).
 */

export type FeaturePlatform = 'web' | 'desktop' | 'mobile';
export const FEATURE_PLATFORMS = ['web', 'desktop', 'mobile'] as const satisfies readonly FeaturePlatform[];

export const FEATURE_ID_RE = /^[a-z][a-z0-9-]{1,48}$/;

export const previewFeatureDescriptorSchema = z.object({
  id: z.string().regex(FEATURE_ID_RE, 'id: lowercase letters, digits and hyphens'),
  name: z.string().min(1).max(80),
  description: z.string().max(500),
  platforms: z.array(z.enum(FEATURE_PLATFORMS)).min(1),
  /** on for people who never touched the toggle */
  default: z.boolean(),
});
export type PreviewFeatureDescriptor = z.infer<typeof previewFeatureDescriptorSchema>;

export const previewFeaturesFileSchema = z
  .object({
    $schema: z.string().optional(),
    features: z.array(previewFeatureDescriptorSchema),
  })
  .refine((f) => new Set(f.features.map((x) => x.id)).size === f.features.length, { message: 'Duplicate feature id' });
export type PreviewFeaturesFile = z.infer<typeof previewFeaturesFileSchema>;

/** Org-level server flag of a feature (absent row = allowed). */
export interface OrgFeatureFlag {
  orgId: Id;
  featureId: string;
  /** false = switched off for the whole org */
  enabled: boolean;
  updatedBy: Id | null;
  updatedAt: IsoDate;
}

export interface PreviewFeatureState extends PreviewFeatureDescriptor {
  /** the org allows the feature (server flag) */
  orgEnabled: boolean;
  /** the person's own toggle (null = never set, `default` applies) */
  userEnabled: boolean | null;
  /** effective for this person on a platform in `platforms` (the client also checks its platform) */
  enabled: boolean;
}

/** GET /api/features */
export interface FeaturesResponse {
  features: PreviewFeatureState[];
}

/** PUT /api/orgs/:orgId/features/:featureId (admin); null resets to the default (allowed) */
export const updateOrgFeatureBodySchema = z.object({ enabled: z.boolean().nullable() });
export type UpdateOrgFeatureBody = z.infer<typeof updateOrgFeatureBodySchema>;

/** PUT /api/me/features/:featureId; null resets to the descriptor default */
export const updateUserFeatureBodySchema = z.object({ enabled: z.boolean().nullable() });
export type UpdateUserFeatureBody = z.infer<typeof updateUserFeatureBodySchema>;

export function resolveFeature(descriptor: PreviewFeatureDescriptor, opts: { orgEnabled?: boolean | null; userEnabled?: boolean | null; platform?: FeaturePlatform }): PreviewFeatureState {
  const orgEnabled = opts.orgEnabled ?? true;
  const userEnabled = opts.userEnabled ?? null;
  const platformOk = !opts.platform || descriptor.platforms.includes(opts.platform);
  return { ...descriptor, orgEnabled, userEnabled, enabled: platformOk && orgEnabled && (userEnabled ?? descriptor.default) };
}

/** Server-side check used by modules (`ctx.services.optional('features')?.isEnabled(...)`). */
export interface FeaturesService {
  list(): PreviewFeatureDescriptor[];
  /** effective state for a person (unknown ids → false) */
  isEnabled(featureId: string, ctx: { orgId: Id; userId: Id }): Promise<boolean>;
  /** org server flag only (unknown ids → false) */
  isOrgEnabled(featureId: string, orgId: Id): Promise<boolean>;
}

/** Ids in preview-features.json referenced from code (keeps them in one place). */
export const PREVIEW_FEATURE_IDS = {
  inbox: 'inbox',
  canvas: 'channel-canvas',
  /** PLQ-494 (D46): the herdr integration (D12) is experimental, opt-in, default off */
  herdr: 'herdr',
  /** PLQ-544 (D54): the Orca integration is experimental, opt-in, default off */
  orca: 'orca',
  /** PLQ-547 (D54): the Rex integration is an experiment, opt-in, default off */
  rex: 'rex',
} as const;
export type PreviewFeatureId = (typeof PREVIEW_FEATURE_IDS)[keyof typeof PREVIEW_FEATURE_IDS];

/**
 * PLQ-543 (D54): the experimental feature of each external workspace tool. While it is off for a
 * device's owner, the device does not look for that tool and no route of it answers (D46).
 */
export const EXTERNAL_WORKSPACE_FEATURES = { herdr: PREVIEW_FEATURE_IDS.herdr, orca: PREVIEW_FEATURE_IDS.orca, rex: PREVIEW_FEATURE_IDS.rex } as const satisfies Record<
  ExternalWorkspaceSource,
  PreviewFeatureId
>;
