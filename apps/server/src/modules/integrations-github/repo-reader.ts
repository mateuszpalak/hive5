import { z } from 'zod';
import type { GithubRead, GithubReadFailure, GithubService, Id, JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { githubClient, GithubNotFound, GithubResponseError, tokenOf, validRepo, type GithubClient } from './client.ts';

const PROTECTING_RULES = new Set(['pull_request', 'required_status_checks', 'non_fast_forward', 'update']);
const SHA_RE = /^[0-9a-f]{40,64}$/;

const repoSchema = z.object({ default_branch: z.string().min(1) });
const branchSchema = z.object({ commit: z.object({ sha: z.string().regex(SHA_RE) }), protected: z.boolean() });
const rulesSchema = z.array(z.object({ type: z.string() }));
const treeSchema = z.object({ truncated: z.boolean().default(false), tree: z.array(z.object({ path: z.string(), type: z.string(), sha: z.string(), size: z.number().optional() })) });
const blobSchema = z.object({ encoding: z.literal('base64'), content: z.string() });

type RepoReader = Pick<GithubService, 'defaultBranchHead' | 'listFiles' | 'readBlob'>;

function failureOf(err: unknown): GithubReadFailure {
  if (!(err instanceof GithubResponseError) || err.rateLimited) return 'failed';
  return [401, 403, 404].includes(err.status) ? 'no_access' : 'failed';
}

export function createRepoReader(ctx: Pick<ModuleContext, 'identity' | 'appFetch' | 'log'>, settingsOf: (orgId: Id) => Promise<JsonObject | null>): RepoReader {
  async function read<T>(orgId: Id, repoId: Id, fn: (api: GithubClient, repo: string, configuredBranch: string | null) => Promise<GithubRead<T>>): Promise<GithubRead<T>> {
    const settings = await settingsOf(orgId);
    if (!settings || !tokenOf(settings)) return { ok: false, reason: 'not_connected' };
    const repo = await ctx.identity.getProjectRepo(repoId);
    if (!repo || repo.orgId !== orgId || !repo.githubRepo || !validRepo(repo.githubRepo)) return { ok: false, reason: 'no_access' };
    try {
      return await fn(githubClient(settings, ctx.appFetch), repo.githubRepo, repo.defaultBranch);
    } catch (err) {
      const reason = failureOf(err);
      ctx.log.debug({ err, repoId, reason }, 'reading a repository on GitHub failed');
      return { ok: false, reason };
    }
  }

  async function hasProtectingRule(api: GithubClient, repo: string, branch: string): Promise<boolean | null> {
    try {
      return (await api.get(repo, `/repos/${repo}/rules/branches/${encodeURIComponent(branch)}`, rulesSchema)).some((r) => PROTECTING_RULES.has(r.type));
    } catch {
      return null;
    }
  }

  return {
    defaultBranchHead: (orgId, repoId) =>
      read(orgId, repoId, async (api, repo, configuredBranch) => {
        const { default_branch: githubDefault } = await api.get(repo, `/repos/${repo}`, repoSchema);
        const branch = configuredBranch ?? githubDefault;
        try {
          const found = await api.get(repo, `/repos/${repo}/branches/${encodeURIComponent(branch)}`, branchSchema);
          return { ok: true, value: { branch, commit: found.commit.sha, protected: found.protected || (await hasProtectingRule(api, repo, branch)) } };
        } catch (err) {
          if (err instanceof GithubNotFound) return { ok: false, reason: 'no_branch' };
          throw err;
        }
      }),
    listFiles: (orgId, repoId, commit) =>
      read(orgId, repoId, async (api, repo) => {
        const { tree, truncated } = await api.get(repo, `/repos/${repo}/git/trees/${encodeURIComponent(commit)}?recursive=1`, treeSchema);
        return { ok: true, value: { truncated, entries: tree.flatMap((e) => (e.type === 'blob' ? [{ path: e.path, sha: e.sha, size: e.size ?? 0 }] : [])) } };
      }),
    readBlob: (orgId, repoId, sha) =>
      read(orgId, repoId, async (api, repo) => {
        const { content } = await api.get(repo, `/repos/${repo}/git/blobs/${encodeURIComponent(sha)}`, blobSchema);
        return { ok: true, value: Buffer.from(content, 'base64').toString('utf8') };
      }),
  };
}
