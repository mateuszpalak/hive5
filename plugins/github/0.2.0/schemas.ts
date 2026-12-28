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
  head: z.looseObject({ ref: z.string(), sha: z.string(), repo: optional(z.looseObject({ full_name: z.string() }).nullable()) }),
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

export const ghCheckRunSchema = z.looseObject({ name: z.string(), status: z.string(), conclusion: z.string().nullable().catch(null), html_url: optional(z.string().nullable()) });
export const ghCommitStatusSchema = z.looseObject({ context: z.string(), state: z.string(), target_url: optional(z.string().nullable()) });
export const ghCommitSchema = z.looseObject({ commit: z.looseObject({ committer: z.looseObject({ date: optional(z.string()) }).nullable().catch(null) }) });

const commitSha = z.string().regex(/^[0-9a-f]{40,64}$/i);
const webhookRepository = z.looseObject({ full_name: z.string() });

export const pingHookSchema = z.looseObject({ hook: z.looseObject({ events: z.array(z.string()) }) });
export const checkSuiteHookSchema = z.looseObject({ action: z.literal('completed'), check_suite: z.looseObject({ head_sha: commitSha }), repository: webhookRepository });
export const statusHookSchema = z.looseObject({ state: z.enum(['success', 'failure', 'error']), sha: commitSha, repository: webhookRepository });
export const pushHookSchema = z.looseObject({ ref: z.string().startsWith('refs/heads/'), deleted: optional(z.boolean()), repository: webhookRepository });
export const reviewHookSchema = z.looseObject({
  action: z.literal('submitted'),
  review: z.looseObject({
    id: z.number(),
    state: z.string(),
    body: optional(z.string().nullable()),
    html_url: z.string(),
    commit_id: optional(z.string().nullable()),
    submitted_at: optional(z.string().nullable()),
    user: ghUserSchema.nullable().catch(null),
  }),
  pull_request: ghPullSchema,
  repository: webhookRepository,
});
export const reviewCommentHookSchema = z.looseObject({
  action: z.literal('created'),
  comment: z.looseObject({
    id: z.number(),
    body: z.string(),
    html_url: z.string(),
    path: z.string(),
    line: optional(z.number().nullable()),
    commit_id: optional(z.string().nullable()),
    pull_request_review_id: optional(z.number().nullable()),
    created_at: optional(z.string()),
    user: ghUserSchema.nullable().catch(null),
  }),
  pull_request: ghPullSchema,
  repository: webhookRepository,
});
