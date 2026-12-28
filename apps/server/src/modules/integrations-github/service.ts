import type { CiChecksQuery, CiChecksResult, GithubAccess, GithubService, Id } from '@hive/contracts';
import { z } from 'zod';
import { decodeJsonArray, type ModuleContext, isModuleOn } from '../../sdk.ts';
import { fetchCiChecks } from './ci-checks.ts';
import { createRepoReader } from './repo-reader.ts';
import { fetchPullRequest } from './pull-request.ts';
import { createPullReads } from './pull-reads.ts';
import { createMerges } from './merges.ts';

export const MODULE_ID = 'integrations-github';

const NO_ACCESS: GithubAccess = { repo: null, token: null };

const repoMappingSchema = z
  .looseObject({ projectId: z.unknown().optional(), repo: z.unknown().optional() })
  .transform((r) => (typeof r.repo === 'string' ? { projectId: r.projectId, repo: r.repo } : null));

export const isGithubOn = (ctx: ModuleContext, orgId: Id): Promise<boolean> => isModuleOn(ctx, orgId, MODULE_ID);

export function createGithubService(ctx: ModuleContext): GithubService {
  async function settingsOf(orgId: Id) {
    if (!(await isGithubOn(ctx, orgId))) return null;
    const raw = await ctx.services
      .optional('apps')
      ?.appSettings(orgId, 'github')
      .catch(() => null);
    return raw?.enabled ? raw.settings : null;
  }

  async function access(orgId: Id, projectId: Id): Promise<GithubAccess> {
    const settings = await settingsOf(orgId);
    if (!settings) return NO_ACCESS;
    const repos = decodeJsonArray(repoMappingSchema, settings['repos'], { log: ctx.log, column: 'integration_settings.github.repos', rowId: orgId });
    const mapped = repos.find((r) => r?.projectId === projectId);
    const primary = mapped ? null : (await ctx.identity.listProjectRepos(projectId)).find((r) => r.primary && r.githubRepo);
    const project = mapped || primary ? null : await ctx.identity.getProject(projectId);
    const repo = mapped?.repo ?? primary?.githubRepo ?? (typeof project?.settings.githubRepo === 'string' ? project.settings.githubRepo : null);
    const token = typeof settings['token'] === 'string' && settings['token'] ? settings['token'] : null;
    return { repo: repo || null, token };
  }

  async function ciChecks(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult> {
    const settings = await settingsOf(orgId);
    if (!settings) return { configured: false, repo: query.repo ?? null, ref: query.ref ?? null, checks: [] };
    let repo = query.repo ?? null;
    if (!repo && query.repoId) {
      const r = await ctx.identity.getProjectRepo(query.repoId);
      if (r && r.orgId === orgId && (!query.projectId || r.projectId === query.projectId)) repo = r.githubRepo;
      if (!repo) return { configured: true, repo: null, ref: query.ref ?? null, checks: [], error: 'The project repository has no name on GitHub' };
    }
    if (!repo && query.projectId) repo = (await access(orgId, query.projectId)).repo;
    if (!repo && typeof settings['defaultRepo'] === 'string' && settings['defaultRepo']) repo = settings['defaultRepo'];
    return fetchCiChecks(settings, { ...query, repo }, ctx.appFetch);
  }

  return {
    access,
    ciChecks,
    pulls: createPullReads({ settingsOf, fetch: ctx.appFetch }),
    merges: createMerges({ settingsOf, fetch: ctx.appFetch }),
    ...createRepoReader(ctx, settingsOf),
    async pullRequest(orgId, input) {
      const settings = await settingsOf(orgId);
      return settings ? fetchPullRequest(settings, input, ctx.appFetch) : null;
    },
  };
}
