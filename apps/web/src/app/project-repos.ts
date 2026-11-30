import {
  githubRepoOfUrl,
  GITHUB_REPO_RE,
  projectRepoSourceError,
  PROJECT_REPO_SLUG_RE,
  SENTRY_PROJECT_RE,
  type CreateProjectRepoBody,
  type ProjectRepo,
  type ProjectRepoRole,
  type ProjectRepoSourceKind,
  type UpdateProjectRepoBody,
} from '@hive/contracts';

/** PLQ-451 (D36): logic of Ustawienia → Projekty → „Repozytoria” (kept apart for tests). */

export const REPO_ROLE_LABEL: Record<ProjectRepoRole, string> = {
  service: 'Usługa',
  frontend: 'Frontend',
  library: 'Biblioteka',
  infra: 'Infrastruktura',
  docs: 'Dokumentacja',
  other: 'Inne',
};

export const REPO_SOURCE_LABEL: Record<ProjectRepoSourceKind, string> = {
  github: 'GitHub',
  url: 'Adres git',
  path: 'Ścieżka na serwerze',
};

export const projectRepoKeys = {
  project: (orgId: string, projectId: string) => ['core', 'project-repos', orgId, projectId] as const,
  org: (orgId: string) => ['core', 'project-repos', orgId] as const,
};

export interface RepoDraft {
  name: string;
  slug: string;
  role: ProjectRepoRole;
  description: string;
  sourceKind: ProjectRepoSourceKind;
  source: string;
  githubRepo: string;
  defaultBranch: string;
  /** PLQ-457: Sentry project slug ("" = none) */
  sentryProject: string;
}

export const EMPTY_REPO_DRAFT: RepoDraft = { name: '', slug: '', role: 'other', description: '', sourceKind: 'github', source: '', githubRepo: '', defaultBranch: '', sentryProject: '' };

export function repoDraftOf(repo: ProjectRepo): RepoDraft {
  return {
    name: repo.name,
    slug: repo.slug,
    role: repo.role,
    description: repo.description,
    sourceKind: repo.sourceKind,
    source: repo.source,
    // for github sources the GitHub name is the source itself
    githubRepo: repo.sourceKind === 'github' ? '' : (repo.githubRepo ?? ''),
    defaultBranch: repo.defaultBranch ?? '',
    sentryProject: repo.sentryProject ?? '',
  };
}

/** The repository name from its source: `acme/payments` → `payments`. */
export function nameFromSource(source: string): string {
  return /([^/:]+?)(?:\.git)?\/?$/.exec(source.trim())?.[1] ?? '';
}

/** Field errors of a draft (empty = it can be saved). */
export function repoDraftErrors(d: RepoDraft): Partial<Record<keyof RepoDraft, string>> {
  const errors: Partial<Record<keyof RepoDraft, string>> = {};
  if (!d.name.trim()) errors.name = 'Podaj nazwę';
  if (d.slug.trim() && !PROJECT_REPO_SLUG_RE.test(d.slug.trim())) errors.slug = 'Małe litery, cyfry i myślniki';
  const source = projectRepoSourceError(d.sourceKind, d.source.trim());
  if (!d.source.trim()) errors.source = 'Podaj źródło repozytorium';
  else if (source) errors.source = source;
  if (d.sourceKind !== 'github' && d.githubRepo.trim() && !GITHUB_REPO_RE.test(d.githubRepo.trim())) errors.githubRepo = 'Format: owner/nazwa';
  if (d.sentryProject.trim() && !SENTRY_PROJECT_RE.test(d.sentryProject.trim())) errors.sentryProject = 'Litery, cyfry, myślniki i podkreślenia';
  return errors;
}

export function createRepoBody(d: RepoDraft): CreateProjectRepoBody {
  return {
    name: d.name.trim(),
    ...(d.slug.trim() ? { slug: d.slug.trim() } : {}),
    role: d.role,
    description: d.description,
    sourceKind: d.sourceKind,
    source: d.source.trim(),
    ...(d.sourceKind !== 'github' && d.githubRepo.trim() ? { githubRepo: d.githubRepo.trim() } : {}),
    ...(d.defaultBranch.trim() ? { defaultBranch: d.defaultBranch.trim() } : {}),
    ...(d.sentryProject.trim() ? { sentryProject: d.sentryProject.trim() } : {}),
  };
}

/** PATCH body with only the changed fields ("" clears the GitHub name or the branch). */
export function updateRepoBody(repo: ProjectRepo, d: RepoDraft): UpdateProjectRepoBody {
  const before = repoDraftOf(repo);
  const body: UpdateProjectRepoBody = {};
  if (d.name.trim() !== before.name) body.name = d.name.trim();
  if (d.slug.trim() && d.slug.trim() !== before.slug) body.slug = d.slug.trim();
  if (d.role !== before.role) body.role = d.role;
  if (d.description !== before.description) body.description = d.description;
  if (d.sourceKind !== before.sourceKind) body.sourceKind = d.sourceKind;
  if (d.source.trim() !== before.source) body.source = d.source.trim();
  if (d.sourceKind !== 'github' && d.githubRepo.trim() !== before.githubRepo) body.githubRepo = d.githubRepo.trim();
  if (d.defaultBranch.trim() !== before.defaultBranch) body.defaultBranch = d.defaultBranch.trim();
  if (d.sentryProject.trim() !== before.sentryProject) body.sentryProject = d.sentryProject.trim();
  return body;
}

/** one line under the repository name: source, GitHub name (when different), branch */
export function repoSummary(repo: ProjectRepo): string {
  const parts = [repo.sourceKind === 'github' ? `GitHub: ${repo.source}` : repo.source];
  if (repo.sourceKind !== 'github' && repo.githubRepo && githubRepoOfUrl(repo.source) !== repo.githubRepo) parts.push(`GitHub: ${repo.githubRepo}`);
  if (repo.defaultBranch) parts.push(`gałąź ${repo.defaultBranch}`);
  if (repo.sentryProject) parts.push(`Sentry: ${repo.sentryProject}`);
  return parts.join(' · ');
}
