import { z } from 'zod';

const optional = <S extends z.ZodType>(schema: S) => schema.optional().catch(undefined);

export const ghUserSchema = z.looseObject({ login: z.string() });
export type GhUser = z.output<typeof ghUserSchema>;

export const ghPullSchema = z.looseObject({
  number: z.number(),
  title: z.string(),
  body: z.string().nullable().catch(null),
  html_url: z.string(),
  state: z.string(),
  draft: optional(z.boolean()),
  merged: optional(z.boolean()),
  user: ghUserSchema.nullable().catch(null),
  head: z.looseObject({ ref: z.string(), sha: z.string() }),
  base: z.looseObject({ ref: z.string(), sha: optional(z.string()) }),
  additions: optional(z.number()),
  deletions: optional(z.number()),
  changed_files: optional(z.number()),
  commits: optional(z.number()),
  mergeable: optional(z.boolean().nullable()),
  labels: optional(z.array(z.looseObject({ name: z.string() }))),
  requested_reviewers: optional(z.array(ghUserSchema)),
  created_at: optional(z.string()),
  updated_at: optional(z.string()),
  closed_at: optional(z.string().nullable()),
  merged_at: optional(z.string().nullable()),
});
export type GhPull = z.output<typeof ghPullSchema>;

export const ghCreatedSchema = z.looseObject({ id: z.number(), html_url: z.string() });
export const ghReviewSchema = z.looseObject({ id: z.number(), html_url: z.string(), state: z.string() });
export const ghRepoSchema = z.looseObject({ default_branch: z.string() });
export const ghCommentSchema = z.looseObject({ id: z.number(), html_url: z.string(), body: optional(z.string().nullable()) });
export const ghFileSchema = z.looseObject({
  filename: z.string(),
  status: z.string(),
  additions: z.number(),
  deletions: z.number(),
  changes: z.number(),
  patch: optional(z.string()),
  previous_filename: optional(z.string()),
});
export const anyAnswer = z.unknown();
