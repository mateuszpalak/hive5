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

export interface GithubPull {
  number: number;
  url: string;
  open: boolean;
  headSha: string;
  headRef: string;
  headRepo: string | null;
  baseRef: string;
  defaultBranch: string;
  conflicts: boolean | null;
}

export interface GithubReview {
  state: string;
  author: string | null;
  body: string;
  comments: { path: string; line: number | null; body: string }[];
}

export interface GithubFailedCheck {
  name: string;
  conclusion: string;
  url: string | null;
  log: string | null;
}

export interface GithubPullReads {
  pull(orgId: Id, input: { repo: string; number: number }): Promise<GithubPull>;
  canWrite(orgId: Id, input: { repo: string; login: string }): Promise<boolean>;
  committedAt(orgId: Id, input: { repo: string; sha: string }): Promise<IsoDate | null>;
  isAhead(orgId: Id, input: { repo: string; from: string; to: string }): Promise<boolean>;
  review(orgId: Id, input: { repo: string; number: number; reviewId: number }): Promise<GithubReview>;
  failedChecks(orgId: Id, input: { repo: string; sha: string }): Promise<GithubFailedCheck[]>;
}

export interface GithubService {
  access(orgId: Id, projectId: Id): Promise<GithubAccess>;
  pullRequest(orgId: Id, input: { repo: string; number: number }): Promise<GithubPullRequest | null>;
  ciChecks(orgId: Id, query: CiChecksQuery): Promise<CiChecksResult>;
  pulls: GithubPullReads;
}
