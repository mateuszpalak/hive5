import { z } from 'zod';
import type { ProjectReposResponse, ProjectsResponse } from '../api.ts';
import { PROJECT_REPO_ROLES, PROJECT_REPO_SOURCE_KINDS, type ProjectSettings } from '../projects.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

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
