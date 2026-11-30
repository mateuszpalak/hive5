import type { Json, JsonObject, Project, ProjectRepo } from '@hive/contracts';
import { compareText } from '@/shell';
import { automationsMessages } from './messages';
import type { IntegrationSummary } from './types';

const { t } = automationsMessages;

/**
 * Project ↔ external resource mappings stored as extra integration settings. GitHub has none since
 * PLQ-451 (D36): its repositories come from the projects' "Repositories" (see `githubRepoRows`).
 */
export const MAPPINGS: Record<string, { key: string; valueKey: string; title: string; help: string; placeholder: string; valueLabel: string }> = {
  sentry: {
    key: 'projects',
    valueKey: 'sentryProject',
    get title() {
      return t('sentry.title');
    },
    get help() {
      return t('sentry.help');
    },
    get placeholder() {
      return t('sentry.placeholder');
    },
    get valueLabel() {
      return t('sentry.valueLabel');
    },
  },
};

export interface MappingRow {
  projectId: string;
  value: string;
}

export function mappingRows(slug: string, settings: JsonObject): MappingRow[] {
  const m = MAPPINGS[slug];
  if (!m) return [];
  const raw = settings[m.key];
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return [];
    const projectId = r['projectId'];
    const value = r[m.valueKey];
    return typeof projectId === 'string' && typeof value === 'string' ? [{ projectId, value }] : [];
  });
}

/**
 * Settings patch for PUT /api/automations/integrations/:slug.
 * Secrets: typed value = set, cleared = null, untouched = omitted (kept on the server).
 */
export function buildSettingsPatch(i: Pick<IntegrationSummary, 'slug' | 'fields'>, values: Record<string, Json>, cleared: Set<string>, rows: MappingRow[]): Record<string, unknown> {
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
  const m = MAPPINGS[i.slug];
  if (m) {
    patch[m.key] = rows.filter((r) => r.projectId && r.value.trim()).map((r) => ({ projectId: r.projectId, [m.valueKey]: r.value.trim() }));
  }
  return patch;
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
