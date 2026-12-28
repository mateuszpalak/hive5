import type { DeployNewIssues, DeployTraffic } from '../deploy-check.ts';
import type { Id, IsoDate } from '../primitives.ts';

export type SentryFailure = 'not_connected' | 'no_permission' | 'rate_limited' | 'failed';
export type SentryRead<T> = { ok: true; value: T } | { ok: false; reason: SentryFailure; retryAt: IsoDate | null };

export interface SentryScope {
  project: string;
  environment: string;
}

export interface SentryPeriod {
  from: IsoDate;
  to: IsoDate;
}

export interface SentryDeploy {
  version: string;
  url: string;
  commits: number | null;
  deployedAt: IsoDate;
}

export type SentryDeployLookup = { found: true; deploy: SentryDeploy } | { found: false; missing: 'no_release' | 'no_deploy' };

export interface SentryReleaseHealth {
  before: DeployTraffic;
  after: DeployTraffic;
  newIssues: DeployNewIssues;
  otherReleases: string[];
}

export interface SentryService {
  isConnected(orgId: Id): Promise<boolean>;
  projectOf(orgId: Id, input: { projectId: Id; repo: string }): Promise<string | null>;
  deployOf(orgId: Id, input: SentryScope & { commit: string; mergedAt: IsoDate; thorough: boolean }): Promise<SentryRead<SentryDeployLookup>>;
  releaseHealth(orgId: Id, input: SentryScope & { version: string; before: SentryPeriod; after: SentryPeriod }): Promise<SentryRead<SentryReleaseHealth>>;
}
