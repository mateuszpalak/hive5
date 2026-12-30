import type { DeployNewIssues, DeployTraffic, IsoDate, SentryDeployLookup, SentryPeriod, SentryReleaseHealth, SentryScope } from '@hive/contracts';
import { z } from 'zod';
import { SentryReadError, type SentryClient } from './client.ts';

const RELEASES_PER_PAGE = 100;
const COMMITS_PER_PAGE = 100;
const MAX_COMMIT_READS = 10;
const MAX_DEPLOY_READS = 5;
const MAX_ISSUES = 25;
const MAX_LISTED_ISSUES = 5;
const MAX_OTHER_RELEASES = 5;
const MAX_TITLE_CHARS = 200;
const CLOCK_SKEW_MS = 10 * 60_000;
const SHORT_SHA_RE = /^[0-9a-f]{7,64}$/;
const SAFE_VERSION_RE = /^[^\s"\\*/]{1,250}$/;

const date = z.string().refine((v) => !Number.isNaN(Date.parse(v)));
const deploySchema = z.object({ environment: z.string(), dateFinished: date });
type Deploy = z.output<typeof deploySchema>;
const releaseSchema = z.object({
  version: z.string(),
  dateCreated: date,
  commitCount: z.number().nullish(),
  deployCount: z.number().nullish(),
  lastCommit: z.object({ id: z.string() }).nullish(),
  lastDeploy: deploySchema.nullish(),
});
type Release = z.output<typeof releaseSchema>;
const releasesSchema = z.array(releaseSchema);
const deploysSchema = z.array(deploySchema);
const commitsSchema = z.array(z.object({ id: z.string() }));
const sessionsSchema = z.object({
  groups: z.array(z.object({ by: z.object({ 'session.status': z.string() }), totals: z.object({ 'sum(session)': z.number().nonnegative().nullable() }) })),
});
const issuesSchema = z.array(
  z.object({ id: z.string().regex(/^\d+$/), shortId: z.string().nullish(), title: z.string().nullish(), count: z.union([z.string(), z.number()]).transform(Number).pipe(z.number().nonnegative()) }),
);

const releasePath = (version: string) => `releases/${encodeURIComponent(version)}/`;

export function versionNames(version: string, commit: string): boolean {
  return version
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .some((part) => SHORT_SHA_RE.test(part) && commit.startsWith(part));
}

const newestReleases = (sentry: SentryClient, project: string): Promise<Release[]> => sentry.get('releases/', { project, per_page: String(RELEASES_PER_PAGE) }, releasesSchema);
const deploysOf = (sentry: SentryClient, project: string, version: string): Promise<Deploy[]> => sentry.get(`${releasePath(version)}deploys/`, { project }, deploysSchema);

async function releaseWith(sentry: SentryClient, input: { project: string; commit: string; mergedAt: IsoDate; thorough: boolean }): Promise<Release | null> {
  const commit = input.commit.toLowerCase();
  const since = Date.parse(input.mergedAt) - CLOCK_SKEW_MS;
  const candidates = (await newestReleases(sentry, input.project))
    .filter((r) => SAFE_VERSION_RE.test(r.version) && Date.parse(r.dateCreated) >= since)
    .sort((a, b) => Date.parse(a.dateCreated) - Date.parse(b.dateCreated));
  const named = candidates.find((r) => versionNames(r.version, commit) || r.lastCommit?.id.toLowerCase() === commit);
  if (named) return named;
  const worthReading = candidates.filter((r) => r.commitCount !== 0 && (input.thorough || r.lastDeploy));
  for (const release of worthReading.slice(0, MAX_COMMIT_READS)) {
    const commits = await sentry.get(`${releasePath(release.version)}commits/`, { per_page: String(COMMITS_PER_PAGE) }, commitsSchema);
    if (commits.some((c) => c.id.toLowerCase() === commit)) return release;
  }
  return null;
}

export async function findDeploy(sentry: SentryClient, input: SentryScope & { commit: string; mergedAt: IsoDate; thorough: boolean }): Promise<SentryDeployLookup> {
  const release = await releaseWith(sentry, input);
  if (!release) return { found: false, missing: 'no_release' };
  const since = Date.parse(input.mergedAt) - CLOCK_SKEW_MS;
  const [first] = (await deploysOf(sentry, input.project, release.version))
    .filter((d) => d.environment === input.environment && Date.parse(d.dateFinished) >= since)
    .sort((a, b) => Date.parse(a.dateFinished) - Date.parse(b.dateFinished));
  if (!first) return { found: false, missing: 'no_deploy' };
  const { version, commitCount } = release;
  return {
    found: true,
    deploy: {
      version,
      url: sentry.page(releasePath(version), { environment: input.environment }),
      commits: commitCount ?? null,
      deployedAt: new Date(first.dateFinished).toISOString(),
    },
  };
}

async function otherReleases(sentry: SentryClient, input: SentryScope & { version: string; from: IsoDate; to: IsoDate }): Promise<string[]> {
  const [from, to] = [Date.parse(input.from), Date.parse(input.to)];
  const inWindow = (d: Deploy) => d.environment === input.environment && Date.parse(d.dateFinished) >= from && Date.parse(d.dateFinished) <= to;
  const others = (await newestReleases(sentry, input.project)).filter((r) => r.version !== input.version && r.lastDeploy);
  const found = others.filter((r) => inWindow(r.lastDeploy!));
  if (found.length) return found.slice(0, MAX_OTHER_RELEASES).map((r) => r.version);
  const hidden = others.filter((r) => r.lastDeploy!.environment !== input.environment && (r.deployCount ?? 0) > 1 && Date.parse(r.lastDeploy!.dateFinished) >= from);
  for (const release of hidden.slice(0, MAX_DEPLOY_READS)) {
    if ((await deploysOf(sentry, input.project, release.version)).some(inWindow)) return [release.version];
  }
  if (hidden.length > MAX_DEPLOY_READS) throw new SentryReadError('failed');
  return [];
}

async function trafficIn(sentry: SentryClient, { project, environment }: SentryScope, period: SentryPeriod, version: string | null): Promise<DeployTraffic> {
  const { groups } = await sentry.get(
    'sessions/',
    {
      project,
      environment,
      field: 'sum(session)',
      groupBy: 'session.status',
      interval: '1h',
      includeSeries: '0',
      start: period.from,
      end: period.to,
      ...(version ? { query: `release:"${version}"` } : {}),
    },
    sessionsSchema,
  );
  const count = (wanted: (status: string) => boolean) => groups.filter((g) => wanted(g.by['session.status'])).reduce((sum, g) => sum + (g.totals['sum(session)'] ?? 0), 0);
  return { ...period, sessions: count(() => true), errored: count((status) => status !== 'healthy') };
}

async function newIssuesIn(sentry: SentryClient, { project, environment }: SentryScope, period: SentryPeriod, version: string): Promise<DeployNewIssues> {
  const issues = await sentry.get(
    'issues/',
    { project, environment, query: `firstRelease:"${version}" level:[error, fatal]`, sort: 'freq', start: period.from, end: period.to, limit: String(MAX_ISSUES) },
    issuesSchema,
  );
  return {
    count: issues.length,
    more: issues.length === MAX_ISSUES,
    top: issues.slice(0, MAX_LISTED_ISSUES).map((i) => ({
      id: i.id,
      shortId: i.shortId ?? null,
      title: (i.title ?? '').slice(0, MAX_TITLE_CHARS),
      events: i.count,
      url: sentry.page(`issues/${i.id}/`),
    })),
  };
}

export async function readReleaseHealth(sentry: SentryClient, input: SentryScope & { version: string; before: SentryPeriod; after: SentryPeriod }): Promise<SentryReleaseHealth> {
  const { version, before, after } = input;
  return {
    otherReleases: await otherReleases(sentry, { ...input, from: before.from, to: after.to }),
    before: await trafficIn(sentry, input, before, null),
    after: await trafficIn(sentry, input, after, version),
    newIssues: await newIssuesIn(sentry, input, after, version),
  };
}
