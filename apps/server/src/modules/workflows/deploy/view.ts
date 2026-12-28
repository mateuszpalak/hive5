import { deployFiguresSchema, type DeployCheck, type DeployFigures, type Id, type JsonObject, type ServerLocale } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { periodsOf } from './schedule.ts';
import * as store from './store.ts';
import type { CheckRow, MergedPullRequest } from './store.ts';
import { errorRate } from './verdict.ts';

const MAX_RATE_DIGITS = 2;

export function readFigures(value: JsonObject | null): DeployFigures | null {
  const parsed = deployFiguresSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

export function figureTexts(locale: ServerLocale, figures: DeployFigures | null): { before: string; after: string; issues: string } {
  if (!figures) return { before: '?', after: '?', issues: '?' };
  const percent = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: MAX_RATE_DIGITS });
  const { before, after, newIssues } = figures;
  return { before: percent.format(errorRate(before)), after: percent.format(errorRate(after)), issues: `${newIssues.count}${newIssues.more ? '+' : ''}` };
}

export const pullRequestUrl = ({ repo, number, url }: Pick<MergedPullRequest, 'repo' | 'number' | 'url'>): string => url ?? `https://github.com/${repo}/pull/${number}`;

const notWatched = (pr: MergedPullRequest): DeployCheck => ({
  id: null,
  runId: pr.runId,
  repo: pr.repo,
  number: pr.number,
  url: pullRequestUrl(pr),
  state: 'unchecked',
  reason: 'off',
  environment: null,
  sentryProject: null,
  release: null,
  until: null,
  figures: null,
  handled: null,
});

function viewOf(row: CheckRow, pr: MergedPullRequest, names: ReadonlyMap<Id, string>): DeployCheck {
  const { releaseVersion: version, releaseUrl, deployedAt } = row;
  return {
    ...notWatched(pr),
    id: row.id,
    state: row.state,
    reason: row.reason,
    environment: row.environment,
    sentryProject: row.sentryProject,
    release: version && releaseUrl && deployedAt ? { version, url: releaseUrl, commits: row.releaseCommits, deployedAt } : null,
    until: deployedAt ? periodsOf(deployedAt, row.watchHours).after.to : null,
    figures: readFigures(row.figures),
    handled: row.handledAt ? { at: row.handledAt, byName: (row.handledBy && names.get(row.handledBy)) || null, taskId: row.fixTaskId } : null,
  };
}

export async function deployChecksOf(ctx: ModuleContext, orgId: Id, runIds: Id[]): Promise<DeployCheck[]> {
  const merged = await store.mergedPullRequestsOf(ctx.db, runIds);
  if (!merged.length) return [];
  const rows = await store.checksOf(
    ctx.db,
    merged.map((pr) => pr.pullRequestId),
  );
  const names = rows.some((r) => r.handledBy) ? new Map((await ctx.identity.listMembers(orgId)).map((m) => [m.userId, m.user.name])) : new Map<Id, string>();
  const watching = new Map(rows.map((r) => [r.pullRequestId, r]));
  return merged.map((pr) => {
    const row = watching.get(pr.pullRequestId);
    return row ? viewOf(row, pr, names) : notWatched(pr);
  });
}
