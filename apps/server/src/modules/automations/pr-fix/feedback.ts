import { z } from 'zod';
import type { JsonObject, PrFixFeedbackKind } from '@hive/contracts';

const MAX_LABEL = 200;

const pullPayloadSchema = z.object({
  repo: z.string().min(1).max(200),
  pr: z.object({
    number: z.number().int().positive(),
    url: z.string().max(500).nullish(),
    head: z.string().min(1).max(255),
    headSha: z.string().regex(/^[0-9a-f]{40,64}$/),
    headRepo: z.string().nullish(),
    fork: z.boolean().optional(),
    base: z.string().min(1).max(255),
  }),
  checks: z.object({ conclusion: z.string(), url: z.string().nullish(), failed: z.array(z.object({ name: z.string() })).optional() }).optional(),
  review: z.object({ id: z.number().int(), state: z.string(), author: z.string().nullable(), url: z.string().nullish() }).optional(),
  comment: z.object({ id: z.number().int() }).optional(),
  conflict: z.object({ base: z.string() }).optional(),
});
type PullPayload = z.output<typeof pullPayloadSchema>;

export interface PullRef {
  subject: string;
  repo: string;
  number: number;
  url: string;
  headSha: string;
  branch: string;
  base: string;
  ownBranch: boolean;
}

export interface NewFeedback {
  key: string;
  kind: PrFixFeedbackKind;
  label: string;
  url: string | null;
  reviewId: number | null;
  author: string | null;
}

export type PullEvent =
  | { kind: 'feedback'; pull: PullRef; feedback: NewFeedback }
  | { kind: 'comment'; pull: PullRef }
  | { kind: 'checks_passed'; pull: PullRef }
  | { kind: 'head'; pull: PullRef }
  | { kind: 'closed'; pull: PullRef };

function pullRef({ repo, pr }: PullPayload): PullRef {
  return {
    subject: `github:${repo.toLowerCase()}#${pr.number}`,
    repo,
    number: pr.number,
    url: pr.url ?? `https://github.com/${repo}/pull/${pr.number}`,
    headSha: pr.headSha,
    branch: pr.head,
    base: pr.base,
    ownBranch: pr.fork !== true && pr.headRepo?.toLowerCase() === repo.toLowerCase() && pr.head !== pr.base,
  };
}

export function checksFeedback(failedNames: readonly string[], url: string | null): NewFeedback {
  return { key: 'checks', kind: 'checks', label: failedNames.join(', ').slice(0, MAX_LABEL), url, reviewId: null, author: null };
}

export function conflictFeedback(headSha: string, base: string): NewFeedback {
  return { key: `conflict:${headSha}`, kind: 'conflict', label: base.slice(0, MAX_LABEL), url: null, reviewId: null, author: null };
}

function feedbackOf(payload: PullPayload): NewFeedback | null {
  if (payload.checks?.conclusion === 'failure') {
    return checksFeedback(
      (payload.checks.failed ?? []).map((c) => c.name),
      payload.checks.url ?? null,
    );
  }
  if (payload.review?.state === 'changes_requested') {
    const { id, author, url } = payload.review;
    return { key: `review:${id}`, kind: 'review', label: (author ?? '').slice(0, MAX_LABEL), url: url ?? null, reviewId: id, author };
  }
  return payload.conflict ? conflictFeedback(payload.pr.headSha, payload.conflict.base) : null;
}

export function pullEventOf(event: string, raw: JsonObject): PullEvent | null {
  const parsed = pullPayloadSchema.safeParse(raw);
  if (!parsed.success) return null;
  const pull = pullRef(parsed.data);
  if (event === 'pull_request.closed') return { kind: 'closed', pull };
  if (event === 'pull_request.synchronize') return { kind: 'head', pull };
  const feedback = feedbackOf(parsed.data);
  if (feedback) return { kind: 'feedback', pull, feedback };
  if (parsed.data.comment) return { kind: 'comment', pull };
  return parsed.data.checks ? { kind: 'checks_passed', pull } : null;
}
