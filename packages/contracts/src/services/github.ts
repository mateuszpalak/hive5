import type { Id } from '../primitives.ts';
import type { CiChecksQuery, CiChecksResult } from '../gates.ts';

export interface GithubAccess {
  repo: string | null;
  token: string | null;
}

export type GithubReadFailure = 'not_connected' | 'no_access' | 'no_branch' | 'failed';
export type GithubRead<T> = { ok: true; value: T } | { ok: false; reason: GithubReadFailure };

export interface GithubBranchHead {
  branch: string;
  commit: string;
  protected: boolean | null;
}

export interface RepoFileEntry {
  path: string;
  sha: string;
  size: number;
}

export interface RepoFileList {
  entries: RepoFileEntry[];
  truncated: boolean;
}

export interface GithubService {
  access(orgId: Id, projectId: Id): Promise<GithubAccess>;
  ciChecks(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
  defaultBranchHead(orgId: Id, repoId: Id): Promise<GithubRead<GithubBranchHead>>;
  listFiles(orgId: Id, repoId: Id, commit: string): Promise<GithubRead<RepoFileList>>;
  readBlob(orgId: Id, repoId: Id, sha: string): Promise<GithubRead<string>>;
}
