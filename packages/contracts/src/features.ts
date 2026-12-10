import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { ExternalWorkspaceSource } from './local-sessions.ts';

export type FeaturePlatform = 'web' | 'desktop' | 'mobile';
export const FEATURE_PLATFORMS = ['web', 'desktop', 'mobile'] as const satisfies readonly FeaturePlatform[];

export const FEATURE_ID_RE = /^[a-z][a-z0-9-]{1,48}$/;

export const previewFeatureDescriptorSchema = z.object({
  id: z.string().regex(FEATURE_ID_RE, 'id: lowercase letters, digits and hyphens'),
  name: z.string().min(1).max(80),
  description: z.string().max(500),
  platforms: z.array(z.enum(FEATURE_PLATFORMS)).min(1),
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

export interface OrgFeatureFlag {
  orgId: Id;
  featureId: string;
  enabled: boolean;
  updatedBy: Id | null;
  updatedAt: IsoDate;
}

export interface PreviewFeatureState extends PreviewFeatureDescriptor {
  orgEnabled: boolean;
  userEnabled: boolean | null;
  enabled: boolean;
}

export interface FeaturesResponse {
  features: PreviewFeatureState[];
}

export const updateOrgFeatureBodySchema = z.object({ enabled: z.boolean().nullable() });
export type UpdateOrgFeatureBody = z.infer<typeof updateOrgFeatureBodySchema>;

export const updateUserFeatureBodySchema = z.object({ enabled: z.boolean().nullable() });
export type UpdateUserFeatureBody = z.infer<typeof updateUserFeatureBodySchema>;

export function resolveFeature(descriptor: PreviewFeatureDescriptor, opts: { orgEnabled?: boolean | null; userEnabled?: boolean | null; platform?: FeaturePlatform }): PreviewFeatureState {
  const orgEnabled = opts.orgEnabled ?? true;
  const userEnabled = opts.userEnabled ?? null;
  const platformOk = !opts.platform || descriptor.platforms.includes(opts.platform);
  return { ...descriptor, orgEnabled, userEnabled, enabled: platformOk && orgEnabled && (userEnabled ?? descriptor.default) };
}

export interface FeaturesService {
  list(): PreviewFeatureDescriptor[];
  isEnabled(featureId: string, ctx: { orgId: Id; userId: Id }): Promise<boolean>;
  isOrgEnabled(featureId: string, orgId: Id): Promise<boolean>;
}

export const PREVIEW_FEATURE_IDS = {
  inbox: 'inbox',
  canvas: 'channel-canvas',
  herdr: 'herdr',
  orca: 'orca',
  rex: 'rex',
} as const;
export type PreviewFeatureId = (typeof PREVIEW_FEATURE_IDS)[keyof typeof PREVIEW_FEATURE_IDS];

export const EXTERNAL_WORKSPACE_FEATURES = { herdr: PREVIEW_FEATURE_IDS.herdr, orca: PREVIEW_FEATURE_IDS.orca, rex: PREVIEW_FEATURE_IDS.rex } as const satisfies Record<
  ExternalWorkspaceSource,
  PreviewFeatureId
>;
