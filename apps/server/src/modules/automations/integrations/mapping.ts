import { jsonObjectSchema, type Id, type JsonObject } from '@hive/contracts';
import { badRequest, decodeJsonArray, type ModuleContext, sm } from '../../../sdk.ts';
import type { IntegrationStore } from './store.ts';

const CORE_PROJECT_KEYS: Record<string, { payloadKey: string; settingsKey: string; mappingKey: string; valueKey: string }> = {
  github: { payloadKey: 'repo', settingsKey: 'githubRepo', mappingKey: 'repos', valueKey: 'repo' },
  sentry: { payloadKey: 'sentryProject', settingsKey: 'sentryProject', mappingKey: 'projects', valueKey: 'sentryProject' },
};

export type ProjectMapping = ReturnType<typeof createProjectMapping>;

export function createProjectMapping(ctx: ModuleContext, store: Pick<IntegrationStore, 'row'>) {
  async function coreMapping(orgId: Id, slug: string): Promise<JsonObject[]> {
    const m = CORE_PROJECT_KEYS[slug];
    if (!m) return [];
    const repos = await ctx.identity.listOrgRepos(orgId);
    const primaryFirst = [...repos].sort((a, b) => Number(b.primary) - Number(a.primary));
    if (slug === 'github') {
      return primaryFirst.filter((r) => r.githubRepo).map((r) => ({ projectId: r.projectId, repoId: r.id, [m.valueKey]: r.githubRepo! }));
    }
    const fromRepos = primaryFirst.filter((r) => r.sentryProject).map((r) => ({ projectId: r.projectId, repoId: r.id, [m.valueKey]: r.sentryProject! }));
    const named = new Set(fromRepos.map((e) => String(e[m.valueKey]).toLowerCase()));
    const rows = await ctx.db<{ id: Id; value: string }[]>`
      SELECT id, settings ->> ${m.settingsKey} AS value FROM projects
      WHERE org_id = ${orgId} AND archived_at IS NULL AND coalesce(settings ->> ${m.settingsKey}, '') <> ''
      ORDER BY created_at`;
    const fromSettings = rows.filter((r) => !named.has(r.value.trim().toLowerCase())).map((r) => ({ projectId: r.id, [m.valueKey]: r.value.trim() }));
    return [...fromRepos, ...fromSettings];
  }

  async function withMapping(orgId: Id, slug: string, settings: JsonObject): Promise<JsonObject> {
    const m = CORE_PROJECT_KEYS[slug];
    if (!m) return settings;
    const explicit = decodeJsonArray(jsonObjectSchema, settings[m.mappingKey], { log: ctx.log, column: `integration_settings.${slug}.${m.mappingKey}`, rowId: orgId });
    const keyOf = (e: JsonObject) => String(e[m.valueKey] ?? '').toLowerCase();
    const known = new Set(explicit.map(keyOf));
    const derived = (await coreMapping(orgId, slug)).filter((d) => !known.has(keyOf(d)));
    return { ...settings, [m.mappingKey]: [...explicit, ...derived] };
  }

  async function legacySentryRows(orgId: Id): Promise<{ projectId: string; sentryProject: string }[]> {
    const raw = (await store.row(orgId, 'sentry'))?.settings['projects'];
    if (!Array.isArray(raw)) return [];
    return raw.flatMap((e) => {
      if (!e || typeof e !== 'object' || Array.isArray(e)) return [];
      const projectId = e['projectId'];
      const sentryProject = e['sentryProject'];
      return typeof projectId === 'string' && typeof sentryProject === 'string' && sentryProject.trim() ? [{ projectId, sentryProject: sentryProject.trim() }] : [];
    });
  }

  async function checkSentryMappingPatch(orgId: Id, value: unknown): Promise<void> {
    if (value === null) return;
    const current = await legacySentryRows(orgId);
    const known = new Set(current.map((r) => `${r.projectId}:${r.sentryProject.toLowerCase()}`));
    const ok =
      Array.isArray(value) &&
      value.every((e) => {
        if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
        const r = e as Record<string, unknown>;
        return typeof r['projectId'] === 'string' && typeof r['sentryProject'] === 'string' && known.has(`${r['projectId']}:${r['sentryProject'].trim().toLowerCase()}`);
      });
    if (!ok) throw badRequest(sm('sentryMappingInProjects'));
  }

  async function withProject(orgId: Id, slug: string, payload: JsonObject): Promise<JsonObject> {
    const mapping = CORE_PROJECT_KEYS[slug];
    const base: JsonObject = { ...payload };
    delete base['repoId'];
    if (!mapping) return base;
    const value = payload[mapping.payloadKey];
    if (slug === 'sentry') {
      delete base['projectId'];
      if (typeof value !== 'string' || !value.trim()) return base;
      return withSentryProject(orgId, base, value.trim());
    }
    const given = typeof payload['projectId'] === 'string' && payload['projectId'] ? payload['projectId'] : null;
    if (typeof value !== 'string' || !value.trim()) return base;
    const repos = await ctx.identity.findReposByGithub(orgId, value.trim());
    const repo = given ? repos.find((r) => r.projectId === given) : repos[0];
    return repo ? { ...base, projectId: repo.projectId, repoId: repo.id } : base;
  }

  async function withSentryProject(orgId: Id, base: JsonObject, sentryProject: string): Promise<JsonObject> {
    const legacy = (await legacySentryRows(orgId)).find((r) => r.sentryProject.toLowerCase() === sentryProject.toLowerCase())?.projectId ?? null;
    const repos = await ctx.identity.findReposBySentry(orgId, sentryProject);
    const repo = legacy ? repos.find((r) => r.projectId === legacy) : repos[0];
    if (repo) return { ...base, projectId: repo.projectId, repoId: repo.id };
    if (legacy) return { ...base, projectId: legacy };
    const [row] = await ctx.db<{ id: Id }[]>`
      SELECT id FROM projects WHERE org_id = ${orgId} AND archived_at IS NULL AND lower(btrim(settings ->> 'sentryProject')) = lower(${sentryProject})
      ORDER BY created_at LIMIT 1`;
    return row ? { ...base, projectId: row.id } : base;
  }

  return { withMapping, checkSentryMappingPatch, withProject };
}
