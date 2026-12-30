import type { Json, JsonObject, Project, ProjectRepo } from '@hive/contracts';
import { compareText } from '@/shell';
import type { IntegrationSummary } from './types';

export type IntegrationState = 'on' | 'off' | 'notSetUp' | 'unavailable';

export function integrationState(i: Pick<IntegrationSummary, 'available' | 'configured' | 'enabled'>): IntegrationState {
  if (!i.available) return 'unavailable';
  if (!i.configured) return 'notSetUp';
  return i.enabled ? 'on' : 'off';
}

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

export type SentrySource = 'older' | 'repository' | 'project';

export interface SentryMappingRow {
  sentryProject: string;
  projectId: string;
  projectName: string;
  repoName: string | null;
  source: SentrySource;
  used: boolean;
}

export function sentryMappingRows(
  legacy: LegacySentryRow[],
  repos: Pick<ProjectRepo, 'projectId' | 'name' | 'primary' | 'sentryProject'>[],
  projects: Pick<Project, 'id' | 'name' | 'settings' | 'createdAt'>[],
): SentryMappingRow[] {
  const names = new Map(projects.map((p) => [p.id, p.name]));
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
