import { jsonObjectSchema, type AppProjectMapping, type Id, type JsonObject } from '@hive/contracts';
import { badRequest, decodeJsonArray, sm, type ModuleContext } from '../../sdk.ts';

export const MODULE_ID = 'integrations-sentry';

interface LegacyRow {
  projectId: string;
  sentryProject: string;
}

async function isOn(ctx: ModuleContext, orgId: Id): Promise<boolean> {
  return (await ctx.services.optional('modules')?.isEnabled(orgId, MODULE_ID)) ?? true;
}

async function legacyRows(ctx: ModuleContext, orgId: Id): Promise<LegacyRow[]> {
  const raw = (await ctx.services.optional('automations')?.appSettings(orgId, 'sentry'))?.settings['projects'];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((e) => {
    if (!e || typeof e !== 'object' || Array.isArray(e)) return [];
    const projectId = e['projectId'];
    const sentryProject = e['sentryProject'];
    return typeof projectId === 'string' && typeof sentryProject === 'string' && sentryProject.trim() ? [{ projectId, sentryProject: sentryProject.trim() }] : [];
  });
}

async function reposNamed(ctx: ModuleContext, orgId: Id, sentryProject: string): Promise<{ id: Id; projectId: Id }[]> {
  return ctx.db<{ id: Id; projectId: Id }[]>`
    SELECT r.id, r.project_id FROM project_repos r JOIN projects p ON p.id = r.project_id
    WHERE r.org_id = ${orgId} AND lower(r.sentry_project) = lower(${sentryProject}) AND p.archived_at IS NULL
    ORDER BY r.is_primary DESC, p.created_at, r.position LIMIT 20`;
}

async function derivedMapping(ctx: ModuleContext, orgId: Id): Promise<JsonObject[]> {
  const repos = [...(await ctx.identity.listOrgRepos(orgId))].sort((a, b) => Number(b.primary) - Number(a.primary));
  const fromRepos: JsonObject[] = repos.flatMap((r) => (r.sentryProject ? [{ projectId: r.projectId, repoId: r.id, sentryProject: r.sentryProject }] : []));
  const named = new Set(fromRepos.map((e) => String(e['sentryProject']).toLowerCase()));
  const rows = await ctx.db<{ id: Id; value: string }[]>`
    SELECT id, settings ->> 'sentryProject' AS value FROM projects
    WHERE org_id = ${orgId} AND archived_at IS NULL AND coalesce(settings ->> 'sentryProject', '') <> ''
    ORDER BY created_at`;
  const fromSettings = rows.filter((r) => !named.has(r.value.trim().toLowerCase())).map((r) => ({ projectId: r.id, sentryProject: r.value.trim() }));
  return [...fromRepos, ...fromSettings];
}

async function projectOf(ctx: ModuleContext, orgId: Id, base: JsonObject, sentryProject: string): Promise<JsonObject> {
  const legacy = (await legacyRows(ctx, orgId)).find((r) => r.sentryProject.toLowerCase() === sentryProject.toLowerCase())?.projectId ?? null;
  const repos = await reposNamed(ctx, orgId, sentryProject);
  const repo = legacy ? repos.find((r) => r.projectId === legacy) : repos[0];
  if (repo) return { ...base, projectId: repo.projectId, repoId: repo.id };
  if (legacy) return { ...base, projectId: legacy };
  const [row] = await ctx.db<{ id: Id }[]>`
    SELECT id FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL AND lower(btrim(settings ->> 'sentryProject')) = lower(${sentryProject})
    ORDER BY created_at LIMIT 1`;
  return row ? { ...base, projectId: row.id } : base;
}

export function createSentryMapping(ctx: ModuleContext): AppProjectMapping {
  async function withMapping(orgId: Id, settings: JsonObject): Promise<JsonObject> {
    if (!(await isOn(ctx, orgId))) return settings;
    const explicit = decodeJsonArray(jsonObjectSchema, settings['projects'], { log: ctx.log, column: 'integration_settings.sentry.projects', rowId: orgId });
    const keyOf = (e: JsonObject) => String(e['sentryProject'] ?? '').toLowerCase();
    const known = new Set(explicit.map(keyOf));
    const derived = (await derivedMapping(ctx, orgId)).filter((d) => !known.has(keyOf(d)));
    return { ...settings, projects: [...explicit, ...derived] };
  }

  async function withProject(orgId: Id, payload: JsonObject): Promise<JsonObject> {
    const base: JsonObject = { ...payload };
    delete base['projectId'];
    const value = payload['sentryProject'];
    if (typeof value !== 'string' || !value.trim() || !(await isOn(ctx, orgId))) return base;
    return projectOf(ctx, orgId, base, value.trim());
  }

  async function checkSettingsPatch(orgId: Id, patch: Record<string, unknown>): Promise<void> {
    const value = patch['projects'];
    if (value === undefined || value === null) return;
    const known = new Set((await legacyRows(ctx, orgId)).map((r) => `${r.projectId}:${r.sentryProject.toLowerCase()}`));
    const ok =
      Array.isArray(value) &&
      value.every((e) => {
        if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
        const r = e as Record<string, unknown>;
        return typeof r['projectId'] === 'string' && typeof r['sentryProject'] === 'string' && known.has(`${r['projectId']}:${r['sentryProject'].trim().toLowerCase()}`);
      });
    if (!ok) throw badRequest(sm('sentryMappingInProjects'));
  }

  return { app: 'sentry', withMapping, withProject, checkSettingsPatch };
}
