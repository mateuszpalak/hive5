import {
  REWORK_CAUSES,
  type FactoryMeasure,
  type FactoryMedian,
  type FactoryResultList,
  type FactoryResultPullRequest,
  type FactoryResults,
  type Id,
  type IsoDate,
  type PullRequestRunLink,
  type PullRequestState,
  type ReworkCause,
  type UsageTotals,
} from '@hive/contracts';

export interface Interval {
  from: IsoDate;
  to: IsoDate | null;
}

export interface LinkedRun {
  id: Id;
  workflowName: string;
  startedAt: IsoDate;
  link: PullRequestRunLink;
  readable: boolean;
  usedAgent: boolean;
  pullRequests: number;
  usage: UsageTotals | null;
  rework: { cause: ReworkCause; at: IsoDate }[];
  waits: Interval[];
}

export interface TrackedPullRequest {
  id: Id;
  repo: string;
  number: number;
  url: string | null;
  state: PullRequestState;
  endedAt: IsoDate | null;
  checkFailed: boolean;
  runs: LinkedRun[];
}

export interface PullRequestFigures extends Omit<FactoryResultPullRequest, 'runs' | 'hiddenRuns'> {
  causes: ReworkCause[];
  runs: LinkedRun[];
}

const ms = (at: IsoDate) => Date.parse(at);

export function median(values: readonly number[]): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export function coveredMs(intervals: readonly Interval[], start: number, end: number): number {
  const clipped = intervals
    .map((i) => ({ from: Math.max(ms(i.from), start), to: Math.min(i.to ? ms(i.to) : end, end) }))
    .filter((i) => i.to > i.from)
    .sort((a, b) => a.from - b.from);
  let total = 0;
  let reached = start;
  for (const i of clipped) {
    total += Math.max(0, i.to - Math.max(i.from, reached));
    reached = Math.max(reached, i.to);
  }
  return total;
}

function costOf(runs: readonly LinkedRun[]): { costUsd: number | null; costPartial: boolean } {
  let total = 0;
  let priced = false;
  let partial = false;
  for (const run of runs) {
    const usage = run.usage?.turns ? run.usage : null;
    if (!usage) {
      partial ||= run.usedAgent;
      continue;
    }
    partial ||= usage.costPartial;
    priced ||= usage.costUsd > 0 || !usage.costPartial;
    total += usage.costUsd / Math.max(1, run.pullRequests);
  }
  return priced ? { costUsd: total, costPartial: partial } : { costUsd: null, costPartial: false };
}

export function figuresOf(pr: TrackedPullRequest & { endedAt: IsoDate }, recordedSince: IsoDate): PullRequestFigures {
  const startedAt = Math.min(...pr.runs.filter((r) => r.link !== 'trigger').map((r) => ms(r.startedAt)));
  const endedAt = ms(pr.endedAt);
  const recorded = pr.runs.every((r) => ms(r.startedAt) >= ms(recordedSince));
  const rounds = pr.runs.flatMap((r) => r.rework).filter((r) => ms(r.at) <= endedAt);
  return {
    id: pr.id,
    repo: pr.repo,
    number: pr.number,
    url: pr.url,
    state: pr.state,
    endedAt: pr.endedAt,
    leadTimeMs: endedAt - startedAt,
    ...costOf(pr.runs),
    rework: recorded ? rounds.length : null,
    causes: recorded ? rounds.map((r) => r.cause) : [],
    waitingMs: recorded
      ? coveredMs(
          pr.runs.flatMap((r) => r.waits),
          startedAt,
          endedAt,
        )
      : null,
    runs: pr.runs,
  };
}

function medianOf(values: readonly (number | null)[]): FactoryMedian {
  const known = values.filter((v) => v !== null);
  return { median: median(known), count: known.length, leftOut: values.length - known.length };
}

export function summarize(ended: readonly PullRequestFigures[]): Pick<FactoryResults, 'merged' | 'closedUnmerged' | 'leadTimeMs' | 'costUsd' | 'firstTime' | 'rework' | 'waitingMs'> {
  const merged = ended.filter((p) => p.state === 'merged');
  const judged = ended.filter((p) => p.rework !== null);
  const causes = Object.fromEntries(REWORK_CAUSES.map((cause) => [cause, 0])) as Record<ReworkCause, number>;
  for (const cause of merged.flatMap((p) => p.causes)) causes[cause] += 1;
  return {
    merged: merged.length,
    closedUnmerged: ended.length - merged.length,
    leadTimeMs: medianOf(merged.map((p) => p.leadTimeMs)),
    costUsd: { ...medianOf(merged.map((p) => p.costUsd)), partial: merged.filter((p) => p.costPartial).length },
    firstTime: { accepted: judged.filter((p) => p.state === 'merged' && p.rework === 0).length, ended: judged.length, leftOut: ended.length - judged.length },
    rework: { ...medianOf(merged.map((p) => p.rework)), total: merged.reduce((sum, p) => sum + (p.rework ?? 0), 0), causes },
    waitingMs: medianOf(merged.map((p) => p.waitingMs)),
  };
}

export function listBehind(measure: FactoryMeasure, ended: readonly PullRequestFigures[], limit: number): FactoryResultList {
  const behind = measure === 'first_time' ? ended : ended.filter((p) => p.state === 'merged');
  const visible = behind.filter((p) => p.runs.some((r) => r.readable));
  const shown = [...visible].sort((a, b) => ms(b.endedAt) - ms(a.endedAt)).slice(0, limit);
  return {
    measure,
    pullRequests: shown.map(({ runs, causes: _causes, ...figures }) => ({
      ...figures,
      runs: runs
        .filter((r) => r.readable)
        .sort((a, b) => ms(a.startedAt) - ms(b.startedAt))
        .map((r) => ({ id: r.id, workflowName: r.workflowName, startedAt: r.startedAt, link: r.link })),
      hiddenRuns: runs.filter((r) => !r.readable).length,
    })),
    more: visible.length - shown.length,
    hiddenPullRequests: behind.length - visible.length,
  };
}
