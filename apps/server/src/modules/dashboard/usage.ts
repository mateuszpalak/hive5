import { EMPTY_USAGE_TOTALS, type Id, type IsoDate, type UsageTotals } from '@hive/contracts';
import type { Logger, Queryable } from '../../sdk.ts';
import type { UsageReportShim } from './shims.ts';

/**
 * „Koszt agentów” widget (PLAN §15.1 p.8): token use and cost today and over the last 7 days, per
 * agent. Uses the agents usage report when the agents module offers one; otherwise reads per-turn
 * rows (`agent_turn_usage`) or, for older data, the per-run `agent_runs.usage`.
 */

export interface AgentUsageRow {
  agentId: Id;
  name: string;
  totals: UsageTotals;
}

export interface UsagePeriod {
  totals: UsageTotals;
  perAgent: AgentUsageRow[];
}

/** GET /api/dashboard/usage */
export interface DashboardUsageResponse {
  /** the viewer's runs, or the whole org for admins */
  scope: 'mine' | 'org';
  source: 'service' | 'turns' | 'runs';
  today: UsagePeriod;
  last7Days: UsagePeriod & { perDay: { day: string; totals: UsageTotals }[] };
  from: IsoDate;
  generatedAt: IsoDate;
}

/** One aggregated (agent, local day) bucket. */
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

/** Local calendar days (YYYY-MM-DD) of the last 7 days, oldest first, for a UTC offset in minutes. */
export function lastDays(now: Date, tzOffsetMin: number, n = 7): string[] {
  const local = new Date(now.getTime() - tzOffsetMin * 60_000);
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) out.push(new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - i)).toISOString().slice(0, 10));
  return out;
}

/** UTC instant of local midnight `daysAgo` days back. */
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
    source: DashboardUsageResponse['source'];
  },
): DashboardUsageResponse {
  const days = lastDays(opts.now, opts.tzOffsetMin);
  const today = days[days.length - 1]!;
  const inRange = buckets.filter((b) => days.includes(b.day));
  const week = period(inRange);
  return {
    scope: opts.scope,
    source: opts.source,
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

interface LocalOpts {
  orgId: Id;
  /** null = whole org */
  userId: Id | null;
  from: Date;
  tzOffsetMin: number;
}

const BUCKET_COLS = `count(*)::int AS turns,
  coalesce(sum(input_tokens), 0)::float8 AS input_tokens, coalesce(sum(output_tokens), 0)::float8 AS output_tokens,
  coalesce(sum(cache_read_tokens), 0)::float8 AS cache_read_tokens, coalesce(sum(cache_write_tokens), 0)::float8 AS cache_write_tokens,
  coalesce(sum(cost_usd), 0)::float8 AS cost_usd, bool_or(cost_usd IS NULL) AS cost_partial`;

async function turnBuckets(db: Queryable, o: LocalOpts): Promise<UsageBucket[]> {
  return db.unsafe<UsageBucket[]>(
    `SELECT t.agent_id, coalesce(a.name, 'Agent') AS name,
            to_char((t.created_at - make_interval(mins => $4::int)) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, ${BUCKET_COLS}
     FROM agent_turn_usage t LEFT JOIN agents a ON a.id = t.agent_id
     WHERE t.org_id = $1 AND t.created_at >= $3 AND ($2::uuid IS NULL OR t.user_id = $2)
     GROUP BY 1, 2, 3`,
    [o.orgId, o.userId, o.from.toISOString(), o.tzOffsetMin] as never[],
  );
}

/** Per-run usage; with `skipTurnRuns` only runs that have no per-turn rows (recorded before v3). */
async function runBuckets(db: Queryable, o: LocalOpts, skipTurnRuns = false): Promise<UsageBucket[]> {
  return db.unsafe<UsageBucket[]>(
    `SELECT agent_id, name, day, ${BUCKET_COLS} FROM (
       SELECT r.agent_id, coalesce(a.name, 'Agent') AS name,
              to_char((r.finished_at - make_interval(mins => $4::int)) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day,
              (r.usage ->> 'inputTokens')::float8 AS input_tokens, (r.usage ->> 'outputTokens')::float8 AS output_tokens,
              (r.usage ->> 'cacheReadTokens')::float8 AS cache_read_tokens, (r.usage ->> 'cacheWriteTokens')::float8 AS cache_write_tokens,
              (r.usage ->> 'costUsd')::float8 AS cost_usd
       FROM agent_runs r LEFT JOIN agents a ON a.id = r.agent_id
       WHERE r.org_id = $1 AND r.finished_at >= $3 AND r.usage IS NOT NULL AND jsonb_typeof(r.usage) = 'object'
         AND ($2::uuid IS NULL OR r.acting_user_id = $2 OR r.executor_user_id = $2)
         ${skipTurnRuns ? 'AND NOT EXISTS (SELECT 1 FROM agent_turn_usage t WHERE t.run_id = r.id)' : ''}
     ) x GROUP BY 1, 2, 3`,
    [o.orgId, o.userId, o.from.toISOString(), o.tzOffsetMin] as never[],
  );
}

async function hasTurnTable(db: Queryable): Promise<boolean> {
  const [r] = await db<{ ok: boolean }[]>`SELECT to_regclass('agent_turn_usage') IS NOT NULL AS ok`;
  return !!r?.ok;
}

export async function dashboardUsage(
  deps: { db: Queryable; log: Logger; service: UsageReportShim | null },
  q: { orgId: Id; userId: Id; admin: boolean; tzOffsetMin: number; now?: Date },
): Promise<DashboardUsageResponse> {
  const now = q.now ?? new Date();
  const scope = q.admin ? 'org' : 'mine';
  const o: LocalOpts = {
    orgId: q.orgId,
    userId: q.admin ? null : q.userId,
    from: localMidnight(now, q.tzOffsetMin, 6),
    tzOffsetMin: q.tzOffsetMin,
  };
  if (deps.service) {
    try {
      const days = lastDays(now, q.tzOffsetMin);
      // one report per local day keeps the per-agent split for "today" and for the week exact
      const reports = await Promise.all(
        days.map((_, i) =>
          deps.service!.usageReport({
            orgId: o.orgId,
            userId: o.userId,
            from: localMidnight(now, q.tzOffsetMin, 6 - i).toISOString(),
            to: (i === 6 ? now : localMidnight(now, q.tzOffsetMin, 5 - i)).toISOString(),
          }),
        ),
      );
      const buckets = reports.flatMap((r, i) =>
        r.perAgent.map((a) => ({
          agentId: a.agentId,
          name: a.name,
          day: days[i]!,
          ...a.totals,
        })),
      );
      return buildUsageResponse(buckets, {
        now,
        tzOffsetMin: q.tzOffsetMin,
        scope,
        source: 'service',
      });
    } catch (err) {
      deps.log.warn({ err }, 'agents usage report failed — falling back to local query');
    }
  }
  if (await hasTurnTable(deps.db).catch(() => false)) {
    try {
      const [turns, legacy] = await Promise.all([turnBuckets(deps.db, o), runBuckets(deps.db, o, true)]);
      return buildUsageResponse([...turns, ...legacy], { now, tzOffsetMin: q.tzOffsetMin, scope, source: 'turns' });
    } catch (err) {
      deps.log.warn({ err }, 'agent_turn_usage query failed — falling back to agent_runs.usage');
    }
  }
  return buildUsageResponse(await runBuckets(deps.db, o), {
    now,
    tzOffsetMin: q.tzOffsetMin,
    scope,
    source: 'runs',
  });
}
