import { z } from 'zod';
import { userSchema } from '../api-responses.ts';
import {
  INVITE_ROLES,
  type ApiTokenInfo,
  type AuthTokenResponse,
  type OrgInvite,
  type OrgInviteResponse,
  type OrgInvitesResponse,
  type OrgMemberProfile,
  type OrgMemberResponse,
  type OrgMembersResponse,
  type ProjectReposResponse,
  type ProjectsResponse,
} from '../api.ts';
import { FEATURE_PLATFORMS, type FeaturePlatform, type FeaturesResponse, type PreviewFeatureState } from '../features.ts';
import { ORG_ROLES, type User } from '../identity.ts';
import { PROJECT_REPO_ROLES, PROJECT_REPO_SOURCE_KINDS, type Project, type ProjectRepo, type ProjectSettings } from '../projects.ts';
import { SIDEBAR_GROUP_SCOPES, type SidebarGroup, type SidebarLayout } from '../sidebar-groups.ts';
import type { UserSettings } from '../user-settings.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export const projectSchema = conforms<Project>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    name: z.string().max(500),
    slug: z.string().max(200),
    description: z.string(),
    settings: unvalidatedObject<ProjectSettings>(),
    createdAt: isoDateSchema,
    archivedAt: isoDateSchema.nullable(),
  }),
);

export const projectsResponseSchema = conforms<ProjectsResponse>()(z.looseObject({ projects: z.array(projectSchema) }));

export interface ProjectResponse {
  project: Project;
}
export const projectResponseSchema = conforms<ProjectResponse>()(z.looseObject({ project: projectSchema }));

export const projectRepoSchema = conforms<ProjectRepo>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    projectId: idSchema,
    slug: z.string().max(200),
    name: z.string().max(500),
    role: tolerantEnum(PROJECT_REPO_ROLES, 'other'),
    description: z.string(),
    sourceKind: tolerantEnum(PROJECT_REPO_SOURCE_KINDS, 'url'),
    source: z.string().max(2000),
    githubRepo: z.string().max(300).nullable(),
    defaultBranch: z.string().max(300).nullable(),
    sentryProject: z.string().max(300).nullable().optional(),
    primary: z.boolean(),
    position: z.number(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  }),
);

export const projectReposResponseSchema = conforms<ProjectReposResponse>()(z.looseObject({ repos: z.array(projectRepoSchema) }));

export const orgMemberProfileSchema = conforms<OrgMemberProfile>()(
  z.looseObject({
    orgId: idSchema,
    userId: idSchema,
    role: tolerantEnum(ORG_ROLES, 'member'),
    joinedAt: isoDateSchema,
    user: userSchema,
    online: z.boolean(),
  }),
);

export const orgMembersResponseSchema = conforms<OrgMembersResponse>()(z.looseObject({ members: z.array(orgMemberProfileSchema) }));
export const orgMemberResponseSchema = conforms<OrgMemberResponse>()(z.looseObject({ member: orgMemberProfileSchema }));

const orgInviteSchema = conforms<OrgInvite>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    email: z.string().max(320),
    role: tolerantEnum(INVITE_ROLES, 'member'),
    invitedBy: z.looseObject({ id: idSchema, name: z.string().max(500) }).nullable(),
    createdAt: isoDateSchema,
    sentAt: isoDateSchema,
    expiresAt: isoDateSchema,
    expired: z.boolean(),
  }),
);

export const orgInvitesResponseSchema = conforms<OrgInvitesResponse>()(z.looseObject({ invites: z.array(orgInviteSchema), serverUrl: z.string().max(2000) }));
export const orgInviteResponseSchema = conforms<OrgInviteResponse>()(z.looseObject({ invite: orgInviteSchema, serverUrl: z.string().max(2000) }));

export interface ApiTokensResponse {
  tokens: ApiTokenInfo[];
}
export const apiTokensResponseSchema = conforms<ApiTokensResponse>()(
  z.looseObject({
    tokens: z.array(z.looseObject({ id: idSchema, name: z.string().max(200), createdAt: isoDateSchema, lastUsedAt: isoDateSchema.nullable(), expiresAt: isoDateSchema })),
  }),
);

export interface ApiTokenCreatedResponse {
  token: string;
}
export const apiTokenCreatedResponseSchema = conforms<ApiTokenCreatedResponse>()(z.looseObject({ token: z.string().min(1).max(4000) }));

function isPlatform(p: string): p is FeaturePlatform {
  return (FEATURE_PLATFORMS as readonly string[]).includes(p);
}

const previewFeatureStateSchema = conforms<PreviewFeatureState>()(
  z.looseObject({
    id: z.string().max(80),
    name: z.string().max(200),
    description: z.string().max(2000),
    platforms: z.array(z.string().max(40)).transform((ps) => ps.filter(isPlatform)),
    default: z.boolean(),
    orgEnabled: z.boolean(),
    userEnabled: z.boolean().nullable(),
    enabled: z.boolean(),
  }),
);

export const featuresResponseSchema = conforms<FeaturesResponse>()(z.looseObject({ features: z.array(previewFeatureStateSchema) }));

const sidebarGroupWireSchema = conforms<SidebarGroup>()(z.looseObject({ id: z.string().max(80), name: z.string().max(200), items: z.array(idSchema) }));

export interface SidebarLayoutResponse {
  layout: SidebarLayout;
}
export const sidebarLayoutResponseSchema = conforms<SidebarLayoutResponse>()(
  z.looseObject({
    layout: z.looseObject({
      scope: z.enum(SIDEBAR_GROUP_SCOPES),
      groups: z.array(sidebarGroupWireSchema),
      collapsed: z.array(z.string().max(200)),
      source: tolerantEnum(['personal', 'org', 'none'], 'none'),
      orgDefault: z.looseObject({ groups: z.array(sidebarGroupWireSchema), updatedAt: isoDateSchema }).nullable(),
    }),
  }),
);

export interface UserSettingsResponse {
  settings: UserSettings;
}
export const userSettingsResponseSchema = conforms<UserSettingsResponse>()(z.looseObject({ settings: unvalidatedObject<UserSettings>() }));

export interface UserResponse {
  user: User;
}
export const userResponseSchema = conforms<UserResponse>()(z.looseObject({ user: userSchema }));

export const authTokenResponseSchema = conforms<AuthTokenResponse>()(z.looseObject({ token: z.string().min(1).max(4000), expiresAt: isoDateSchema, user: userSchema }));
