import type { CoreCloneErrorCode, CoreClonePhase, ProjectRepo } from '@hive/contracts';

export const CLONE_CAPABILITY = 'repo-clone';

export interface CloneTarget {
  repoId: string;
  url: string;
  branch: string | null;
  slug: string;
  relativeDir: string;
}

const SSH_SCP_RE = /^[^\s/@:]+@[^\s/:]+:\S+$/;

export function cloneUrl(repo: Pick<ProjectRepo, 'sourceKind' | 'source' | 'githubRepo'>): string | null {
  if (repo.sourceKind === 'github') return repo.githubRepo ? `https://github.com/${repo.githubRepo}.git` : null;
  if (repo.sourceKind !== 'url') return null;
  const url = repo.source.trim();
  if (url.startsWith('https://')) {
    const authority = url.slice('https://'.length).split('/')[0] ?? '';
    return authority && !authority.includes('@') && !/\s/.test(url) ? url : null;
  }
  if (url.startsWith('ssh://') && !/\s/.test(url)) return url;
  return SSH_SCP_RE.test(url) ? url : null;
}

export function cloneTarget(projectSlug: string, repo: Pick<ProjectRepo, 'id' | 'slug' | 'sourceKind' | 'source' | 'githubRepo' | 'defaultBranch'>): CloneTarget | null {
  const url = cloneUrl(repo);
  if (!url) return null;
  return { repoId: repo.id, url, branch: repo.defaultBranch || null, slug: repo.slug, relativeDir: `${projectSlug}/${repo.slug}` };
}

export function joinFolder(parent: string, name: string): string {
  const windows = parent.includes('\\') && !parent.includes('/');
  const sep = windows ? '\\' : '/';
  const trimmed = parent.replace(/[\\/]+$/, '');
  return `${trimmed || sep}${trimmed ? sep : ''}${name}`;
}

export type CloneState =
  | { status: 'running'; cloneId: string | null; dir: string | null; phase: CoreClonePhase; percent: number | null }
  | { status: 'saving'; dir: string }
  | { status: 'failed'; code: CloneFailureCode; message: string | null; dir: string | null };

export type CloneFailureCode = CoreCloneErrorCode | 'save_failed' | 'start_failed';

export const CLONE_ERROR_KEYS = {
  no_access: 'error.noAccess',
  branch_not_found: 'error.branchNotFound',
  target_not_empty: 'error.targetNotEmpty',
  disk_full: 'error.diskFull',
  git_missing: 'error.gitMissing',
  network: 'error.network',
  timeout: 'error.timeout',
  cancelled: 'error.cancelled',
  origin_mismatch: 'error.originMismatch',
  failed: 'error.failed',
  save_failed: 'error.saveFailed',
  start_failed: 'error.startFailed',
} as const satisfies Record<CloneFailureCode, `error.${string}`>;
