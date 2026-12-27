import { EMPTY_USAGE_TOTALS, type AgentsUsageService, type AgentUsageRow, type DashboardUsageResponse, type Id, type UsagePeriod, type UsageTotals } from '@hive/contracts';

export interface UsageBucket {
  agentId: Id;
  name: string;
  day: string;
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costPartial: boolean;
}

export function addTotals(a: UsageTotals, b: UsageTotals): UsageTotals {
  return {
    turns: a.turns + b.turns,
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    costUsd: Math.round((a.costUsd + b.costUsd) * 1e6) / 1e6,
    costPartial: a.costPartial || b.costPartial,
  };
}

function bucketTotals(b: UsageBucket): UsageTotals {
  return {
    turns: b.turns,
    inputTokens: b.inputTokens,
    outputTokens: b.outputTokens,
    cacheReadTokens: b.cacheReadTokens,
    cacheWriteTokens: b.cacheWriteTokens,
    costUsd: b.costUsd,
    costPartial: b.costPartial,
  };
}

function period(buckets: readonly UsageBucket[]): UsagePeriod {
  const per = new Map<Id, AgentUsageRow>();
  let totals = { ...EMPTY_USAGE_TOTALS };
  for (const b of buckets) {
    const t = bucketTotals(b);
    totals = addTotals(totals, t);
    const prev = per.get(b.agentId);
    per.set(b.agentId, {
      agentId: b.agentId,
      name: b.name,
      totals: prev ? addTotals(prev.totals, t) : t,
    });
  }
  const perAgent = [...per.values()].sort((x, y) => y.totals.costUsd - x.totals.costUsd || y.totals.outputTokens + y.totals.inputTokens - (x.totals.outputTokens + x.totals.inputTokens));
  return { totals, perAgent };
}

export function lastDays(now: Date, tzOffsetMin: number, n = 7): string[] {
  const local = new Date(now.getTime() - tzOffsetMin * 60_000);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - i)).toISOString().slice(0, 10));
  return out;
}

export function localMidnight(now: Date, tzOffsetMin: number, daysAgo: number): Date {
  const local = new Date(now.getTime() - tzOffsetMin * 60_000);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysAgo) + tzOffsetMin * 60_000);
}

export function buildUsageResponse(
  buckets: readonly UsageBucket[],
  opts: {
    now: Date;
    tzOffsetMin: number;
    scope: 'mine' | 'org';
  },
): DashboardUsageResponse {
  const days = lastDays(opts.now, opts.tzOffsetMin);
  const today = days[days.length - 1]!;
  const inRange = buckets.filter((b) => days.includes(b.day));
  const week = period(inRange);
  return {
    scope: opts.scope,
    source: 'service',
    today: period(inRange.filter((b) => b.day === today)),
    last7Days: {
      ...week,
      perDay: days.map((day) => ({
        day,
        totals: inRange
          .filter((b) => b.day === day)
          .reduce((acc, b) => addTotals(acc, bucketTotals(b)), {
            ...EMPTY_USAGE_TOTALS,
          }),
      })),
    },
    from: localMidnight(opts.now, opts.tzOffsetMin, 6).toISOString(),
    generatedAt: opts.now.toISOString(),
  };
}

const TOP_AGENTS = 50;

export async function dashboardUsage(usage: Pick<AgentsUsageService, 'report'>, q: { orgId: Id; userId: Id; admin: boolean; tzOffsetMin: number; now?: Date }): Promise<DashboardUsageResponse> {
  const now = q.now ?? new Date();
  const days = lastDays(now, q.tzOffsetMin);
  const midnight = (daysAgo: number) => localMidnight(now, q.tzOffsetMin, daysAgo);
  const reports = await Promise.all(
    days.map((_, i) => usage.report({ orgId: q.orgId, ...(q.admin ? {} : { userId: q.userId }), from: midnight(6 - i), to: i === 6 ? now : midnight(5 - i) }, { topAgents: TOP_AGENTS })),
  );
  const buckets = reports.flatMap((r, i) => r.perAgent.map((a) => ({ agentId: a.agentId, name: a.name, day: days[i]!, ...a.totals })));
  return buildUsageResponse(buckets, { now, tzOffsetMin: q.tzOffsetMin, scope: q.admin ? 'org' : 'mine' });
}
