import { jsonObjectSchema, type AppProjectMapping, type Id, type JsonObject } from '@hive/contracts';
import { decodeJsonArray, type ModuleContext } from '../../sdk.ts';
import { isGithubOn } from './service.ts';

async function reposNamed(ctx: ModuleContext, orgId: Id, githubRepo: string): Promise<{ id: Id; projectId: Id }[]> {
  return ctx.db<{ id: Id; projectId: Id }[]>`
    SELECT r.id, r.project_id FROM project_repos r JOIN projects p ON p.id = r.project_id
    WHERE r.org_id = ${orgId} AND lower(r.github_repo) = lower(${githubRepo}) AND p.archived_at IS NULL
    ORDER BY r.is_primary DESC, p.created_at, r.position LIMIT 20`;
}

export function createGithubMapping(ctx: ModuleContext): AppProjectMapping {
  async function withMapping(orgId: Id, settings: JsonObject): Promise<JsonObject> {
    if (!(await isGithubOn(ctx, orgId))) return settings;
    const explicit = decodeJsonArray(jsonObjectSchema, settings['repos'], { log: ctx.log, column: 'integration_settings.github.repos', rowId: orgId });
    const keyOf = (e: JsonObject) => String(e['repo'] ?? '').toLowerCase();
    const known = new Set(explicit.map(keyOf));
    const repos = [...(await ctx.identity.listOrgRepos(orgId))].sort((a, b) => Number(b.primary) - Number(a.primary));
    const derived: JsonObject[] = repos.flatMap((r) => (r.githubRepo && !known.has(r.githubRepo.toLowerCase()) ? [{ projectId: r.projectId, repoId: r.id, repo: r.githubRepo }] : []));
    return { ...settings, repos: [...explicit, ...derived] };
  }

  async function withProject(orgId: Id, payload: JsonObject): Promise<JsonObject> {
    const value = payload['repo'];
    if (typeof value !== 'string' || !value.trim() || !(await isGithubOn(ctx, orgId))) return payload;
    const given = typeof payload['projectId'] === 'string' && payload['projectId'] ? payload['projectId'] : null;
    const repos = await reposNamed(ctx, orgId, value.trim());
    const repo = given ? repos.find((r) => r.projectId === given) : repos[0];
    return repo ? { ...payload, projectId: repo.projectId, repoId: repo.id } : payload;
  }

  return { app: 'github', withMapping, withProject };
}
