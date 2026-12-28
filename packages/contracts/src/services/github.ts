import type { Id, IsoDate } from '../primitives.ts';
import type { PullRequestState } from '../factory-results.ts';
import type { CiChecksQuery, CiChecksResult } from '../gates.ts';

export interface GithubAccess {
  repo: string | null;
  token: string | null;
}

export interface GithubPullRequest {
  state: PullRequestState;
  url: string;
  fromFork: boolean;
  mergedAt: IsoDate | null;
  closedAt: IsoDate | null;
}

export interface GithubService {
  access(orgId: Id, projectId: Id): Promise<GithubAccess>;
  pullRequest(orgId: Id, input: { repo: string; number: number }): Promise<GithubPullRequest | null>;
  ciChecks(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
}
