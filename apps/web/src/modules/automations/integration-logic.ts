import type { Json, JsonObject, Project, ProjectRepo } from '@hive/contracts';
import { compareText } from '@/shell';
import type { IntegrationSummary } from './types';

/**
 * PLQ-599 (PLQ-596 c1): older explicit Sentry rows (`settings.projects`, [{ projectId,
 * sentryProject }]) that migration 616 could not move into Projects. Read-only: they can only be
 * removed. The Sentry project of a Hive5 project is set in Projects (a repository, then the project).
 */
export interface LegacySentryRow {
  projectId: string;
  sentryProject: string;
}

export function legacySentryRows(settings: JsonObject): LegacySentryRow[] {
  const raw = settings['projects'];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return [];
    const projectId = r['projectId'];
    const sentryProject = r['sentryProject'];
    return typeof projectId === 'string' && typeof sentryProject === 'string' && sentryProject.trim() ? [{ projectId, sentryProject: sentryProject.trim() }] : [];
  });
}

/**
 * Settings patch for PUT /api/automations/integrations/:slug.
 * Secrets: typed value = set, cleared = null, untouched = omitted (kept on the server).
 */
export function buildSettingsPatch(i: Pick<IntegrationSummary, 'slug' | 'fields'>, values: Record<string, Json>, cleared: Set<string>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const f of i.fields) {
    if (cleared.has(f.key)) {
      patch[f.key] = null;
      continue;
    }
    if (!(f.key in values)) continue;
    const v = values[f.key];
    if (f.type === 'secret' && (v === '' || v === undefined)) continue;
    patch[f.key] = typeof v === 'string' ? v.trim() : v;
  }
  return patch;
}

/** Where a Sentry project's events go, in the order the server applies (PLQ-599). */
export type SentrySource = 'older' | 'repository' | 'project';

export interface SentryMappingRow {
  sentryProject: string;
  projectId: string;
  projectName: string;
  /** repository name when the repository maps it */
  repoName: string | null;
  source: SentrySource;
  /** false = an earlier row of the order already takes this Sentry project */
  used: boolean;
}

/**
 * What Settings → Integrations → Sentry shows: older explicit rows first (they still win), then
 * every project repository with a Sentry project (primary first), then every project with a
 * project-level Sentry project. The first row for a Sentry project is the one that is used.
 */
export function sentryMappingRows(
  legacy: LegacySentryRow[],
  repos: Pick<ProjectRepo, 'projectId' | 'name' | 'primary' | 'sentryProject'>[],
  projects: Pick<Project, 'id' | 'name' | 'settings' | 'createdAt'>[],
): SentryMappingRow[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  // the server's order: primary repositories first, then older projects first
  const created = new Map(projects.map((p) => [p.id, p.createdAt]));
  const byAge = (a: string, b: string) => (created.get(a) ?? '').localeCompare(created.get(b) ?? '');
  const seen = new Set<string>();
  const row = (sentryProject: string, projectId: string, repoName: string | null, source: SentrySource): SentryMappingRow => {
    const key = sentryProject.toLowerCase();
    const used = !seen.has(key);
    seen.add(key);
    return { sentryProject, projectId, projectName: names.get(projectId) ?? projectId, repoName, source, used };
  };
  const out: SentryMappingRow[] = legacy.map((l) => row(l.sentryProject, l.projectId, null, 'older'));
  const fromRepos = repos
    .filter((r) => r.sentryProject && names.has(r.projectId))
    .map((r, i) => ({ r, i }))
    .sort((a, b) => Number(b.r.primary) - Number(a.r.primary) || byAge(a.r.projectId, b.r.projectId) || a.i - b.i)
    .map((x) => x.r);
  for (const r of fromRepos) out.push(row(r.sentryProject!, r.projectId, r.name, 'repository'));
  for (const p of [...projects].sort((a, b) => byAge(a.id, b.id))) {
    const value = typeof p.settings.sentryProject === 'string' ? p.settings.sentryProject.trim() : '';
    if (value) out.push(row(value, p.id, null, 'project'));
  }
  return out;
}

/** PLQ-451: what Integracje → GitHub shows: every project repository with a GitHub name. */
export interface GithubRepoRow {
  repo: string;
  projectId: string;
  projectName: string;
  repoName: string;
  primary: boolean;
}

export function githubRepoRows(repos: ProjectRepo[], projects: Pick<Project, 'id' | 'name'>[]): GithubRepoRow[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
  return repos
    .filter((r) => r.githubRepo && names.has(r.projectId))
    .map((r) => ({ repo: r.githubRepo!, projectId: r.projectId, projectName: names.get(r.projectId)!, repoName: r.name, primary: r.primary }))
    .sort((a, b) => compareText(a.projectName, b.projectName) || Number(b.primary) - Number(a.primary) || a.repo.localeCompare(b.repo));
}
