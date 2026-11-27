import type { AgentsUsageService, UsageFilter } from '@hive/contracts';
import {
  EMPTY_USAGE_TOTALS,
  type AgentTurnUsage,
  type Id,
  type IsoDate,
  type RunTriggerKind,
  type TokenUsage,
  type UsageReport,
  type UsageTotals,
} from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';

/**
 * PLAN §15.1 p.8 — token use and cost per agent turn. Every `usage` event of a run (one per
 * provider `result`: the SDK query, a hive-core / device turn, a steered or recovered turn) becomes
 * one `agent_turn_usage` row. Reports aggregate per run, per day (UTC) and per agent.
 */

interface UsageRow {
  id: Id;
  runId: Id;
  agentId: Id;
  orgId: Id;
  userId: Id;
  turn: number;
  provider: string;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  durationMs: number | null;
  trigger: RunTriggerKind | null;
  workflowRunId: Id | null;
  createdAt: IsoDate;
}

const COLS = `id, run_id, agent_id, org_id, user_id, turn, provider, model,
  input_tokens::float8 AS input_tokens, output_tokens::float8 AS output_tokens,
  cache_read_tokens::float8 AS cache_read_tokens, cache_write_tokens::float8 AS cache_write_tokens,
  cost_usd::float8 AS cost_usd, duration_ms, trigger, workflow_run_id, created_at`;

const n = (v: unknown): number => {
  const x = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : 0;
  return Number.isFinite(x) && x > 0 ? Math.round(x) : 0;
};

/** Per-turn delta of a run's usage reports. */
export interface TurnUsageInput {
  runId: Id;
  agentId: Id;
  orgId: Id;
  userId: Id;
  provider: string;
  model: string | null;
  trigger: RunTriggerKind | null;
  workflowRunId: Id | null;
}

/**
 * Converts the provider's usage reports of one run into per-turn rows. Tokens are per turn; the CLI
 * reports `total_cost_usd` cumulatively for its process (a hive-core session answering a steered
 * message reports the sum so far), so the turn's cost is the increase — a lower value means a new
 * process (recovery after a restart) and is taken as is.
 */
export class TurnCostTracker {
  #lastCost: number | null = null;

  costOf(reported: number | undefined | null): number | null {
    if (reported === undefined || reported === null || !Number.isFinite(reported) || reported < 0) return null;
    const prev = this.#lastCost;
    this.#lastCost = reported;
    if (prev === null || reported < prev) return Math.round(reported * 1e6) / 1e6;
    return Math.round((reported - prev) * 1e6) / 1e6;
  }
}

export class UsageRecorder {
  readonly #ctx: Pick<ModuleContext, 'db' | 'bus' | 'log'>;
  readonly #runs = new Map<Id, { tracker: TurnCostTracker; chain: Promise<unknown>; lastAt: number }>();

  constructor(ctx: Pick<ModuleContext, 'db' | 'bus' | 'log'>) {
    this.#ctx = ctx;
  }

  /** Record one turn (serialised per run: turn numbers follow the order of the reports). */
  record(input: TurnUsageInput, usage: TokenUsage, audience: Id[]): Promise<AgentTurnUsage | null> {
    let state = this.#runs.get(input.runId);
    if (!state) {
      state = { tracker: new TurnCostTracker(), chain: Promise.resolve(), lastAt: Date.now() };
      this.#runs.set(input.runId, state);
    }
    const s = state;
    const now = Date.now();
    const durationMs = now - s.lastAt;
    s.lastAt = now;
    const costUsd = s.tracker.costOf(usage.costUsd);
    const p = s.chain
      .catch(() => {})
      .then(async () => {
        const row = await insertTurnUsage(this.#ctx.db, { ...input, usage, costUsd, durationMs });
        if (row) await this.#ctx.bus.emit('agent.usage.recorded', { usage: row }, { audience: { users: [...new Set(audience)] } });
        return row;
      })
      .catch((err: unknown) => {
        this.#ctx.log.warn({ err, runId: input.runId }, 'recording turn usage failed');
        return null;
      });
    s.chain = p;
    return p;
  }

  /** the run finished — forget its in-memory state once pending writes are done */
  async finish(runId: Id): Promise<void> {
    const s = this.#runs.get(runId);
    if (!s) return;
    await s.chain.catch(() => {});
    this.#runs.delete(runId);
  }
}

export async function insertTurnUsage(db: Queryable, input: TurnUsageInput & { usage: TokenUsage; costUsd: number | null; durationMs: number | null }): Promise<AgentTurnUsage | null> {
  const u = input.usage;
  const [row] = await db<UsageRow[]>`
    INSERT INTO agent_turn_usage (run_id, agent_id, org_id, user_id, turn, provider, model, input_tokens, output_tokens,
                                  cache_read_tokens, cache_write_tokens, cost_usd, duration_ms, trigger, workflow_run_id)
    SELECT ${input.runId}, ${input.agentId}, ${input.orgId}, ${input.userId},
           coalesce((SELECT max(turn) FROM agent_turn_usage WHERE run_id = ${input.runId}), 0) + 1,
           ${input.provider}, ${input.model}, ${n(u.inputTokens)}, ${n(u.outputTokens)}, ${n(u.cacheReadTokens)}, ${n(u.cacheWriteTokens)},
           ${input.costUsd}, ${input.durationMs === null ? null : Math.max(0, Math.min(input.durationMs, 2_000_000_000))}, ${input.trigger}, ${input.workflowRunId}
    RETURNING ${db.unsafe(COLS)}`;
  return row ? toUsage(row) : null;
}

function toUsage(row: UsageRow): AgentTurnUsage {
  return {
    ...row,
    inputTokens: Number(row.inputTokens),
    outputTokens: Number(row.outputTokens),
    cacheReadTokens: Number(row.cacheReadTokens),
    cacheWriteTokens: Number(row.cacheWriteTokens),
    costUsd: row.costUsd === null ? null : Number(row.costUsd),
  };
}

export async function listRunUsage(db: Queryable, runId: Id): Promise<AgentTurnUsage[]> {
  const rows = await db<UsageRow[]>`SELECT ${db.unsafe(COLS)} FROM agent_turn_usage WHERE run_id = ${runId} ORDER BY turn`;
  return rows.map(toUsage);
}

interface TotalsRow {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number | null;
  unknownCost: number;
}

const TOTALS_SQL = `count(*)::int AS turns,
  coalesce(sum(input_tokens), 0)::float8 AS input_tokens, coalesce(sum(output_tokens), 0)::float8 AS output_tokens,
  coalesce(sum(cache_read_tokens), 0)::float8 AS cache_read_tokens, coalesce(sum(cache_write_tokens), 0)::float8 AS cache_write_tokens,
  coalesce(sum(cost_usd), 0)::float8 AS cost_usd, count(*) FILTER (WHERE cost_usd IS NULL)::int AS unknown_cost`;

function toTotals(r: TotalsRow | undefined): UsageTotals {
  if (!r || !r.turns) return { ...EMPTY_USAGE_TOTALS };
  return {
    turns: Number(r.turns),
    inputTokens: Number(r.inputTokens),
    outputTokens: Number(r.outputTokens),
    cacheReadTokens: Number(r.cacheReadTokens),
    cacheWriteTokens: Number(r.cacheWriteTokens),
    costUsd: Math.round(Number(r.costUsd ?? 0) * 1e6) / 1e6,
    costPartial: Number(r.unknownCost) > 0,
  };
}

export type { UsageFilter } from '@hive/contracts';

function where(db: Queryable, f: UsageFilter) {
  return db`u.org_id = ${f.orgId} AND u.created_at >= ${f.from} AND u.created_at < ${f.to}
    ${f.agentId ? db`AND u.agent_id = ${f.agentId}` : db``}
    ${f.runId ? db`AND u.run_id = ${f.runId}` : db``}
    ${f.userId ? db`AND u.user_id = ${f.userId}` : db``}`;
}

export async function usageTotals(db: Queryable, f: UsageFilter): Promise<UsageTotals> {
  const [row] = await db<TotalsRow[]>`SELECT ${db.unsafe(TOTALS_SQL)} FROM agent_turn_usage u WHERE ${where(db, f)}`;
  return toTotals(row);
}

/** UTC day keys from `from` to `to` (inclusive of the day of `to - 1ms`). */
export function dayKeys(from: Date, to: Date): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate()));
  const end = new Date(to.getTime() - 1);
  while (d.getTime() <= end.getTime() && out.length < 400) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

export async function usageReport(db: Queryable, f: UsageFilter, opts: { topAgents?: number } = {}): Promise<UsageReport> {
  const [totals, days, agents, users] = await Promise.all([
    usageTotals(db, f),
    db<(TotalsRow & { day: string })[]>`
      SELECT to_char(date_trunc('day', u.created_at AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day, ${db.unsafe(TOTALS_SQL)}
      FROM agent_turn_usage u WHERE ${where(db, f)} GROUP BY 1 ORDER BY 1`,
    db<(TotalsRow & { agentId: Id; name: string })[]>`
      SELECT u.agent_id, a.name, ${db.unsafe(TOTALS_SQL)}
      FROM agent_turn_usage u JOIN agents a ON a.id = u.agent_id WHERE ${where(db, f)}
      GROUP BY u.agent_id, a.name ORDER BY sum(coalesce(u.cost_usd, 0)) DESC, sum(u.input_tokens + u.output_tokens) DESC LIMIT ${opts.topAgents ?? 10}`,
    db<(TotalsRow & { userId: Id; name: string })[]>`
      SELECT u.user_id, coalesce(nullif(p.name, ''), p.email, '') AS name, ${db.unsafe(TOTALS_SQL)}
      FROM agent_turn_usage u LEFT JOIN users p ON p.id = u.user_id WHERE ${where(db, f)}
      GROUP BY u.user_id, p.name, p.email ORDER BY sum(coalesce(u.cost_usd, 0)) DESC, sum(u.input_tokens + u.output_tokens) DESC LIMIT 50`,
  ]);
  const byDay = new Map(days.map((d) => [d.day, toTotals(d)]));
  return {
    totals,
    perDay: dayKeys(f.from, f.to).map((day) => ({ day, totals: byDay.get(day) ?? { ...EMPTY_USAGE_TOTALS } })),
    perAgent: agents.map((a) => ({ agentId: a.agentId, name: a.name, totals: toTotals(a) })),
    perUser: users.map((u) => ({ userId: u.userId, name: u.name, totals: toTotals(u) })),
    from: f.from.toISOString(),
    to: f.to.toISOString(),
  };
}

/** Per-run totals of many runs at once (run lists). */
export async function runTotals(db: Queryable, runIds: Id[]): Promise<Map<Id, UsageTotals>> {
  if (!runIds.length) return new Map();
  const rows = await db<(TotalsRow & { runId: Id })[]>`
    SELECT u.run_id, ${db.unsafe(TOTALS_SQL)} FROM agent_turn_usage u WHERE u.run_id = ANY(${runIds}::uuid[]) GROUP BY u.run_id`;
  return new Map(rows.map((r) => [r.runId, toTotals(r)]));
}

/** `[from, to)` covering the last `days` UTC days including today. */
export function lastDays(days: number, now = new Date()): { from: Date; to: Date } {
  const to = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
  const from = new Date(to.getTime() - Math.max(1, Math.min(days, 366)) * 86_400_000);
  return { from, to };
}

export type { AgentsUsageService } from '@hive/contracts';

export function createUsageService(db: Queryable): AgentsUsageService {
  return {
    report: (filter, opts) => usageReport(db, filter, opts),
    totals: (filter) => usageTotals(db, filter),
    async runUsage(runId) {
      const turns = await listRunUsage(db, runId);
      const totals = turns.reduce<UsageTotals>(
        (t, r) => ({
          turns: t.turns + 1,
          inputTokens: t.inputTokens + r.inputTokens,
          outputTokens: t.outputTokens + r.outputTokens,
          cacheReadTokens: t.cacheReadTokens + r.cacheReadTokens,
          cacheWriteTokens: t.cacheWriteTokens + r.cacheWriteTokens,
          costUsd: Math.round((t.costUsd + (r.costUsd ?? 0)) * 1e6) / 1e6,
          costPartial: t.costPartial || r.costUsd === null,
        }),
        { ...EMPTY_USAGE_TOTALS },
      );
      return { totals, turns };
    },
    async dashboard({ orgId, userId, isAdmin, now }) {
      const scope = isAdmin ? 'org' : 'mine';
      const base = { orgId, ...(isAdmin ? {} : { userId }) };
      const [today, last7Days] = await Promise.all([usageTotals(db, { ...base, ...lastDays(1, now) }), usageTotals(db, { ...base, ...lastDays(7, now) })]);
      return { today, last7Days, scope };
    },
  };
}
