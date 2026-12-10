import { z } from 'zod';
import type { OrgMembersResponse, ProjectReposResponse, ProjectsResponse } from '../api.ts';
import { ORG_ROLES } from '../identity.ts';
import { PROJECT_REPO_ROLES, PROJECT_REPO_SOURCE_KINDS, type ProjectSettings } from '../projects.ts';
import type { ProviderAccountStatus } from '../providers.ts';
import { userSchema } from '../api-responses.ts';
import { conforms, droppable, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

const nullableDate = isoDateSchema.nullable();

export const projectsResponseSchema = conforms<ProjectsResponse>()(
  z.looseObject({
    projects: z.array(
      z.looseObject({
        id: idSchema,
        orgId: idSchema,
        name: z.string(),
        slug: z.string(),
        description: z.string().default(''),
        settings: unvalidatedObject<ProjectSettings>().catch({}),
        createdAt: isoDateSchema,
        archivedAt: nullableDate,
      }),
    ),
  }),
);

export const projectReposResponseSchema = conforms<ProjectReposResponse>()(
  z.looseObject({
    repos: z.array(
      z.looseObject({
        id: idSchema,
        orgId: idSchema,
        projectId: idSchema,
        slug: z.string(),
        name: z.string(),
        role: tolerantEnum(PROJECT_REPO_ROLES, 'other'),
        description: z.string().default(''),
        sourceKind: tolerantEnum(PROJECT_REPO_SOURCE_KINDS, 'path'),
        source: z.string(),
        githubRepo: z.string().nullable(),
        defaultBranch: z.string().nullable(),
        sentryProject: z.string().nullable().optional(),
        primary: z.boolean(),
        position: z.number(),
        createdAt: isoDateSchema,
        updatedAt: isoDateSchema,
      }),
    ),
  }),
);

export const orgMembersResponseSchema = conforms<OrgMembersResponse>()(
  z.looseObject({
    members: z.array(
      z.looseObject({
        orgId: idSchema,
        userId: idSchema,
        role: tolerantEnum(ORG_ROLES, 'member'),
        joinedAt: isoDateSchema,
        user: userSchema,
        online: z.boolean().default(false),
      }),
    ),
  }),
);

const providerAccountSchema = z.looseObject({ email: z.string().optional(), plan: z.string().optional(), organization: z.string().optional() });

export const providerStatusResponseSchema = conforms<{ status: ProviderAccountStatus }>()(
  z.looseObject({
    status: z.looseObject({
      provider: z.string(),
      connected: z.boolean(),
      account: droppable(providerAccountSchema),
      pendingLogin: z.boolean().optional(),
      error: z.string().optional(),
      checkedAt: isoDateSchema,
      source: tolerantEnum(['server', 'devices'], 'server').optional(),
      devices: z
        .array(
          z.looseObject({
            deviceId: idSchema,
            name: z.string(),
            online: z.boolean(),
            loggedIn: z.boolean().nullable(),
            account: droppable(providerAccountSchema),
            error: z.string().optional(),
            checkedAt: nullableDate,
          }),
        )
        .optional(),
      serverLogin: droppable(z.looseObject({ stored: z.boolean(), allowed: z.boolean() })),
    }),
  }),
);
