import type { Id } from '../primitives.ts';
import type { CiChecksQuery, CiChecksResult } from '../gates.ts';

export interface GithubAccess {
  repo: string | null;
  token: string | null;
}

export interface GithubService {
  access(orgId: Id, projectId: Id): Promise<GithubAccess>;
  ciChecks(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
}
