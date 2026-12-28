import { z } from 'zod';
import { httpUrlSchema } from './external-url.ts';
import type { PullRequestState } from './factory-results.ts';
import type { CiCheck } from './gates.ts';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const MERGE_METHODS = ['squash', 'merge', 'rebase'] as const;
export type MergeMethod = (typeof MERGE_METHODS)[number];

export interface MergeBlock {
  key: string;
  params?: Record<string, string | number>;
}

export interface PullRequestReviews {
  approvedBy: string[];
  changesRequestedBy: string[];
  waitingFor: string[];
}

export interface PullRequestDetails {
  title: string;
  headSha: string;
  headRef: string;
  baseRef: string;
  checks: CiCheck[] | null;
  reviews: PullRequestReviews;
  methods: MergeMethod[];
  githubAccount: string | null;
  changedAfterGate: boolean;
}

export interface PullRequestMerged {
  at: IsoDate | null;
  byName: string | null;
  headSha: string | null;
  commit: string | null;
  githubAccount: string | null;
}

export interface RunPullRequest {
  id: Id;
  runId: Id;
  repo: string;
  number: number;
  url: string;
  state: PullRequestState;
  details: PullRequestDetails | null;
  block: MergeBlock | null;
  merged: PullRequestMerged | null;
  completes: { nodeId: string; label: string } | null;
}

const logins = z.array(z.string());

export const runPullRequestSchema = conforms<RunPullRequest>()(
  z.object({
    id: idSchema,
    runId: idSchema,
    repo: z.string(),
    number: z.number().int(),
    url: httpUrlSchema,
    state: tolerantEnum(['open', 'merged', 'closed'], 'closed'),
    details: z
      .object({
        title: z.string(),
        headSha: z.string(),
        headRef: z.string(),
        baseRef: z.string(),
        checks: z.array(z.object({ name: z.string(), state: tolerantEnum(['success', 'failure', 'pending'], 'pending'), url: z.string().nullish() })).nullable(),
        reviews: z.object({ approvedBy: logins, changesRequestedBy: logins, waitingFor: logins }),
        methods: z.array(z.enum(MERGE_METHODS)),
        githubAccount: z.string().nullable(),
        changedAfterGate: z.boolean(),
      })
      .nullable(),
    block: z.object({ key: z.string(), params: z.record(z.string(), z.union([z.string(), z.number()])).optional() }).nullable(),
    merged: z.object({ at: isoDateSchema.nullable(), byName: z.string().nullable(), headSha: z.string().nullable(), commit: z.string().nullable(), githubAccount: z.string().nullable() }).nullable(),
    completes: z.object({ nodeId: z.string(), label: z.string() }).nullable(),
  }),
);

export const runPullRequestsResponseSchema = z.object({ pullRequests: z.array(runPullRequestSchema) });

export const mergePullRequestBodySchema = z.object({
  headSha: z.string().regex(/^[0-9a-f]{40,64}$/),
  method: z.enum(MERGE_METHODS),
  completeNodeId: z.string().min(1).max(80).optional(),
});
export type MergePullRequestBody = z.infer<typeof mergePullRequestBodySchema>;

export const mergePullRequestResponseSchema = z.object({ pullRequest: runPullRequestSchema, stepCompleted: z.boolean() });
export type MergePullRequestResponse = z.infer<typeof mergePullRequestResponseSchema>;
