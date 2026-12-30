import { z } from 'zod';
import type { GithubPullRequest, JsonObject } from '@hive/contracts';
import { githubClient, tokenOf, validRepo } from './client.ts';

const pullSchema = z.object({
  state: z.enum(['open', 'closed']),
  html_url: z.string(),
  merged_at: z.iso.datetime().nullable(),
  closed_at: z.iso.datetime().nullable(),
  merge_commit_sha: z.string().nullish(),
  head: z.object({ repo: z.object({ full_name: z.string() }).nullable() }),
});

export async function fetchPullRequest(settings: JsonObject | null, input: { repo: string; number: number }, fetchImpl: typeof fetch): Promise<GithubPullRequest | null> {
  if (!settings || !tokenOf(settings) || !validRepo(input.repo)) return null;
  const pull = await githubClient(settings, fetchImpl).get(input.repo, `/repos/${input.repo}/pulls/${input.number}`, pullSchema);
  return {
    state: pull.merged_at ? 'merged' : pull.state,
    url: pull.html_url,
    fromFork: pull.head.repo?.full_name.toLowerCase() !== input.repo.toLowerCase(),
    mergedAt: pull.merged_at,
    closedAt: pull.closed_at,
    mergeCommit: pull.merged_at ? (pull.merge_commit_sha ?? null) : null,
  };
}
