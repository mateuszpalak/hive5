import {
  agentChainSettingsBodySchema,
  DEFAULT_AGENT_CHAIN_LIMITS,
  roleAtLeast,
  windowShareUsed,
  type AgentChainLimits,
  type AgentChainSettings,
  type ChainBrake,
  type ChainBrakeStatus,
  type ChainStep,
  type DashboardDecision,
  type Id,
  type OrgRole,
  type ProviderLimits,
  type ProvidersService,
} from '@hive/contracts';
import { randomUUID } from 'node:crypto';
import type { ModuleContext, Queryable, Localizable, ServerLocale } from '../../sdk.ts';
import { conflict, forbidden, notFound, sm, renderLocalizable, renderServerMessage } from '../../sdk.ts';

/**
 * F12: the autonomy brake of agent ↔ agent chains (packages/contracts/src/limit-guard.ts).
 *
 * A chain is what agents do after one human message in a conversation: every agent reply that
 * mentions another agent starts more runs (chat `AgentRunner`). Before those runs start the chat
 * asks `check()`; when the chain already used its allowance (`maxRuns` agent-triggered runs, or
 * `maxFiveHourPercent` of the payer's 5-hour window since the agents started calling each other)
 * the runs are not started: a brake card waits for the payer (or an admin). "Continue (+N)" grants
 * N more runs (and as much of the window again) and the chat starts the waiting runs
 * (`agent.chain.continued`); "Stop the chain" ends it. Only runs paid by the same payer in the
 * same chain count (PLQ-414 `resolveRunPayer`: chat runs are paid by the human of the chain).
 *
 * PLQ-440: the window is the one of the provider of the agent that runs the turn (Claude or Codex,
 * D29). Each provider gets its own baseline the first time the chain starts one of its agents, and
 * its own share; a provider without a reading has an unknown share (never 0 %).
 */

interface ChainRow {
  id: Id;
  orgId: Id;
  channelId: Id;
  chainId: Id;
  payerId: Id;
  usedRuns: number;
  extraRuns: number;
  /** per provider: the payer's 5-hour window when the chain first started one of its agents */
  startWindows: Record<string, FiveHourReading> | null;
  /** per provider: "Continue (+N)" raised the allowed share by this much */
  extraPercents: Record<string, number> | null;
  status: 'active' | 'paused' | 'stopped';
}

interface BrakeRow {
  id: Id;
  chainRowId: Id;
  orgId: Id;
  channelId: Id;
  triggerMessageId: Id;
  pendingAgentIds: Id[];
  reason: 'runs' | 'percent';
  provider: string;
  runCount: number;
  allowedRuns: number;
  percentUsed: string | number | null;
  allowedPercent: string | number;
  grantRuns: number;
  status: ChainBrakeStatus;
  decidedBy: Id | null;
  decidedAt: string | null;
  createdAt: string;
  chainId: Id;
  payerId: Id;
}

interface FiveHourReading {
  usedPercent: number;
  resetsAt: string | null;
}

const DEFAULT_PROVIDER = 'claude';
const num = (v: string | number | null): number | null => (v === null || v === undefined ? null : Number(v));

export function createChainBrakes(ctx: ModuleContext, deps: { providers: ProvidersService }) {
  const { db } = ctx;

  async function limitsFor(orgId: Id, channelId: Id | null): Promise<AgentChainLimits> {
    const rows = await db<{ channelId: Id | null; maxRuns: number; maxFiveHourPercent: number }[]>`
      SELECT channel_id, max_runs, max_five_hour_percent FROM agent_chain_settings
      WHERE org_id = ${orgId} AND (channel_id IS NULL OR channel_id = ${channelId})`;
    const row = rows.find((r) => r.channelId !== null) ?? rows.find((r) => r.channelId === null);
    return row ? { maxRuns: row.maxRuns, maxFiveHourPercent: row.maxFiveHourPercent } : { ...DEFAULT_AGENT_CHAIN_LIMITS };
  }

  /**
   * The payer's 5-hour window of `provider`: the stored reading, or (when there is none, or it is
   * stale) a fresh one from the provider (cached by the plugin), so a chain gets its baseline at
   * the start. Null: unknown.
   */
  async function fiveHour(payerId: Id, provider: string, opts: { fetch?: boolean } = {}): Promise<FiveHourReading | null> {
    const pick = (l: ProviderLimits | null | undefined) => {
      const w = l?.windows.find((x) => x.id === 'five_hour' && typeof x.usedPercent === 'number');
      return w ? { usedPercent: w.usedPercent!, resetsAt: w.resetsAt } : null;
    };
    const stored = (await deps.providers.latestLimits([payerId], provider).catch(() => null))?.get(payerId);
    const reading = pick(stored);
    if (reading && !stored?.stale) return reading;
    if (opts.fetch === false) return reading;
    const fresh = await deps.providers.limits(payerId, provider).catch(() => null);
    return pick(fresh) ?? reading;
  }

  /** the providers of the agents about to run (first-seen order; an unknown agent counts as Claude) */
  async function providersOf(agentIds: Id[]): Promise<string[]> {
    const rows = await db<{ id: Id; provider: string | null }[]>`SELECT id, provider FROM agents WHERE id = ANY(${agentIds}::uuid[])`;
    const byId = new Map(rows.map((r) => [r.id, r.provider || DEFAULT_PROVIDER]));
    return [...new Set(agentIds.map((id) => byId.get(id) ?? DEFAULT_PROVIDER))];
  }

  /** the chain's share of `provider`'s window since its baseline (null: unknown) and the allowed share */
  function share(chain: Pick<ChainRow, 'startWindows' | 'extraPercents'>, provider: string, now: FiveHourReading | null, limits: AgentChainLimits) {
    const start = chain.startWindows?.[provider];
    const used = now && start && typeof start.usedPercent === 'number' ? windowShareUsed({ usedPercent: Number(start.usedPercent), resetsAt: start.resetsAt ?? null }, now) : null;
    return { provider, used, allowed: limits.maxFiveHourPercent + Number(chain.extraPercents?.[provider] ?? 0) };
  }

  async function names(table: 'agents' | 'users', ids: Id[]): Promise<Map<Id, string>> {
    if (!ids.length) return new Map();
    const rows =
      table === 'agents'
        ? await db<{ id: Id; name: string }[]>`SELECT id, name FROM agents WHERE id = ANY(${ids}::uuid[])`
        : await db<{ id: Id; name: string }[]>`SELECT id, coalesce(nullif(name, ''), email) AS name FROM users WHERE id = ANY(${ids}::uuid[])`;
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async function steps(chainId: Id, payerId: Id): Promise<ChainStep[]> {
    const runs = await db<{ id: Id; agentId: Id; actingUserId: Id; status: string; provenance: { kind?: string; actorId?: string } | null; costUsd: string | null }[]>`
      SELECT r.id, r.agent_id, r.acting_user_id, r.status, r.provenance,
             (SELECT sum(u.cost_usd) FROM agent_turn_usage u WHERE u.run_id = r.id) AS cost_usd
      FROM agent_runs r
      WHERE r.context ->> 'chainId' = ${chainId} AND coalesce(r.executor_user_id, r.acting_user_id) = ${payerId}
      ORDER BY r.started_at LIMIT 60`;
    const agentIds = [...new Set(runs.flatMap((r) => [r.agentId, ...(r.provenance?.kind === 'agent' && r.provenance.actorId ? [r.provenance.actorId] : [])]))];
    const [agents, users] = await Promise.all([names('agents', agentIds), names('users', [...new Set(runs.map((r) => r.actingUserId))])]);
    return runs.map((r) => {
      const byAgent = r.provenance?.kind === 'agent' && r.provenance.actorId ? r.provenance.actorId : null;
      return {
        runId: r.id,
        agentId: r.agentId,
        agentName: agents.get(r.agentId) ?? 'Agent',
        calledBy: byAgent ? { kind: 'agent' as const, id: byAgent, name: agents.get(byAgent) ?? 'Agent' } : { kind: 'user' as const, id: r.actingUserId, name: users.get(r.actingUserId) ?? 'Someone' },
        status: r.status,
        costUsd: Math.round(Number(r.costUsd ?? 0) * 10_000) / 10_000,
      };
    });
  }

  async function view(row: BrakeRow): Promise<ChainBrake> {
    const [chainSteps, agentNames, payer, channel, window] = await Promise.all([
      steps(row.chainId, row.payerId),
      names('agents', row.pendingAgentIds),
      names('users', [row.payerId]),
      ctx.services
        .optional('chat')
        ?.getChannel(row.channelId)
        .catch(() => null) ?? Promise.resolve(null),
      // the stored reading only: listing cards never calls the provider
      fiveHour(row.payerId, row.provider || DEFAULT_PROVIDER, { fetch: false }),
    ]);
    return {
      id: row.id,
      orgId: row.orgId,
      channelId: row.channelId,
      channelName: channel?.name ?? '',
      chainId: row.chainId,
      payerId: row.payerId,
      payerName: payer.get(row.payerId) ?? null,
      status: row.status,
      reason: row.reason,
      provider: row.provider || DEFAULT_PROVIDER,
      runCount: row.runCount,
      allowedRuns: row.allowedRuns,
      percentUsed: num(row.percentUsed),
      payerFiveHourPercent: window ? Math.round(window.usedPercent) : null,
      allowedPercent: Number(row.allowedPercent),
      costUsd: Math.round(chainSteps.reduce((sum, s) => sum + s.costUsd, 0) * 10_000) / 10_000,
      steps: chainSteps,
      triggerMessageId: row.triggerMessageId,
      pendingAgentIds: row.pendingAgentIds,
      pendingAgentNames: row.pendingAgentIds.map((id) => agentNames.get(id) ?? 'Agent'),
      grant: row.grantRuns,
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt ? new Date(row.decidedAt).toISOString() : null,
      createdAt: new Date(row.createdAt).toISOString(),
    };
  }

  const SELECT = () => db`
    SELECT b.*, c.chain_id, c.payer_id FROM agent_chain_brakes b JOIN agent_chains c ON c.id = b.chain_row_id`;

  async function get(id: Id): Promise<ChainBrake | null> {
    const [row] = await db<BrakeRow[]>`${SELECT()} WHERE b.id = ${id}`;
    return row ? view(row) : null;
  }

  async function emit(brake: ChainBrake): Promise<void> {
    await ctx.bus.emit('agent.chain_brake.changed', { brake }, { audience: [{ channel: brake.channelId }, { users: [brake.payerId] }] });
  }

  /** PLQ-485 (D42): title and body in the recipient's language */
  async function notify(userId: Id, n: { title: Localizable; body: Localizable; link: string }): Promise<void> {
    const locale = await ctx.identity.localeOf(userId);
    const title = renderLocalizable(locale, n.title);
    const body = renderLocalizable(locale, n.body);
    await ctx.bus.emit('notification', { notification: { id: randomUUID(), kind: 'approval', title, body, link: n.link, createdAt: new Date().toISOString() } }, { audience: { users: [userId] } });
  }

  return {
    limitsFor,

    /**
     * Before the chat starts runs for agents mentioned by an agent reply: may they run now? When
     * not, the runs wait on a brake card (created here) for the payer's decision.
     */
    async check(input: { orgId: Id; channelId: Id; chainId: Id; payerId: Id; triggerMessageId: Id; agentIds: Id[] }): Promise<{ allowed: boolean; brake?: ChainBrake }> {
      if (!input.agentIds.length) return { allowed: true };
      const limits = await limitsFor(input.orgId, input.channelId);
      // the window of the provider of each agent that would run the turn (PLQ-440)
      const providers = await providersOf(input.agentIds);
      const readings = new Map(await Promise.all(providers.map(async (p) => [p, await fiveHour(input.payerId, p)] as const)));
      const baselines: Record<string, FiveHourReading> = {};
      for (const [p, r] of readings) if (r) baselines[p] = { usedPercent: r.usedPercent, resetsAt: r.resetsAt };
      // the chain's row is created when the agents start calling each other; each provider's 5-hour
      // baseline is its first reading in the chain (`EXCLUDED || existing`: existing baselines win)
      const [chain] = await db<ChainRow[]>`
        INSERT INTO agent_chains (org_id, channel_id, chain_id, payer_id, start_windows)
        VALUES (${input.orgId}, ${input.channelId}, ${input.chainId}, ${input.payerId}, ${db.json(baselines as never)})
        ON CONFLICT (chain_id, payer_id) DO UPDATE SET
          start_windows = EXCLUDED.start_windows || agent_chains.start_windows,
          updated_at = now()
        RETURNING *`;
      if (!chain) return { allowed: true };
      if (chain.status === 'stopped') return { allowed: false };
      const allowedRuns = limits.maxRuns + chain.extraRuns;
      const shares = providers.map((p) => share(chain, p, readings.get(p) ?? null, limits));
      // the provider furthest over its allowance brakes; otherwise the card reports the first one
      const over = shares.filter((x) => x.used !== null && x.used >= x.allowed).sort((a, b) => b.used! - b.allowed - (a.used! - a.allowed))[0];
      const shown = over ?? shares[0]!;
      const percentUsed = shown.used;
      const allowedPercent = shown.allowed;
      const overPercent = Boolean(over);
      const n = input.agentIds.length;
      if (!overPercent) {
        // reserve the runs atomically: parallel branches of the chain cannot overshoot together
        const [ok] = await db<{ usedRuns: number }[]>`
          UPDATE agent_chains SET used_runs = used_runs + ${n}, updated_at = now()
          WHERE id = ${chain.id} AND status = 'active' AND used_runs + ${n} <= ${allowedRuns} RETURNING used_runs`;
        if (ok) return { allowed: true };
      }
      const [fresh] = await db<{ usedRuns: number }[]>`SELECT used_runs FROM agent_chains WHERE id = ${chain.id}`;
      const runCount = fresh?.usedRuns ?? chain.usedRuns;
      const overRuns = runCount + n > allowedRuns;

      // another branch of the chain already waits, or the allowance is used up: this one waits too
      const [row] = await db<{ id: Id }[]>`
        INSERT INTO agent_chain_brakes (chain_row_id, org_id, channel_id, trigger_message_id, pending_agent_ids, reason, provider, run_count, allowed_runs, percent_used, allowed_percent, grant_runs)
        VALUES (${chain.id}, ${input.orgId}, ${input.channelId}, ${input.triggerMessageId}, ${input.agentIds}::uuid[], ${overPercent && !overRuns ? 'percent' : 'runs'}, ${shown.provider},
                ${runCount}, ${allowedRuns}, ${percentUsed}, ${allowedPercent}, ${limits.maxRuns})
        RETURNING id`;
      await db`UPDATE agent_chains SET status = 'paused', updated_at = now() WHERE id = ${chain.id} AND status = 'active'`;
      const brake = (await get(row!.id))!;
      await emit(brake);
      const chat = ctx.services.optional('chat');
      const channel = chat ? await chat.getChannel(input.channelId).catch(() => null) : null;
      await notify(input.payerId, {
        title: sm('notify.chainSteps', { count: runCount }),
        body:
          channel && (channel.kind === 'public' || channel.kind === 'private')
            ? sm('notify.chainWaitingIn', { channel: channel.name, agents: brake.pendingAgentNames.join(', ') })
            : sm('notify.chainWaiting', { agents: brake.pendingAgentNames.join(', ') }),
        // `chainBrake=<id>`: the Notice Island shows the card from the link
        link: `/chat/${input.channelId}?chainBrake=${brake.id}`,
      });
      ctx.log.info({ chainId: input.chainId, runCount, allowedRuns, provider: shown.provider, percentUsed, allowedPercent }, 'agent chain braked');
      return { allowed: false, brake };
    },

    async decide(id: Id, userId: Id, role: OrgRole | null, action: 'continue' | 'stop'): Promise<ChainBrake> {
      const [row] = await db<BrakeRow[]>`${SELECT()} WHERE b.id = ${id}`;
      if (!row || !role) throw notFound(sm('notFound'));
      if (row.payerId !== userId && !roleAtLeast(role, 'admin')) throw forbidden(sm('chainDecidedPersonWhoseLimitAgents'));
      if (row.status !== 'pending') throw conflict(sm('decisionAlreadyMade'));
      const pending = await db<{ id: Id; triggerMessageId: Id; pendingAgentIds: Id[] }[]>`
        UPDATE agent_chain_brakes SET status = ${action === 'continue' ? 'continued' : 'stopped'}, decided_by = ${userId}, decided_at = now()
        WHERE chain_row_id = ${row.chainRowId} AND status = 'pending' RETURNING id, trigger_message_id, pending_agent_ids`;
      if (!pending.length) throw conflict(sm('decisionAlreadyMade'));
      if (action === 'continue') {
        // N more agent runs from here, and as much of each provider's 5-hour window again
        const limits = await limitsFor(row.orgId, row.channelId);
        const [chain] = await db<ChainRow[]>`SELECT * FROM agent_chains WHERE id = ${row.chainRowId}`;
        const runCount = chain?.usedRuns ?? row.runCount;
        // the runs that waited start now and take their share of the grant
        const waiting = pending.reduce((sum, p) => sum + p.pendingAgentIds.length, 0);
        const extras: Record<string, number> = { ...(chain?.extraPercents ?? {}) };
        for (const p of Object.keys(chain?.startWindows ?? {})) {
          const { used } = share(chain!, p, await fiveHour(row.payerId, p), limits);
          if (used !== null) extras[p] = Math.max(Number(extras[p] ?? 0), used);
        }
        await db`
          UPDATE agent_chains SET status = 'active', updated_at = now(), used_runs = used_runs + ${waiting},
            extra_runs = greatest(extra_runs, ${runCount + row.grantRuns - limits.maxRuns}),
            extra_percents = ${db.json(extras as never)}
          WHERE id = ${row.chainRowId}`;
      } else {
        await db`UPDATE agent_chains SET status = 'stopped', updated_at = now() WHERE id = ${row.chainRowId}`;
      }
      await ctx.audit({
        orgId: row.orgId,
        actor: { kind: 'user', id: userId },
        action: action === 'continue' ? 'agent.chain.continued' : 'agent.chain.stopped',
        target: row.chainId,
        data: { brakeId: row.id, channelId: row.channelId },
      });
      for (const p of pending) {
        const settled = await get(p.id);
        if (settled) await emit(settled);
        if (action === 'continue') {
          await ctx.bus.emit('agent.chain.continued', { brakeId: p.id, orgId: row.orgId, channelId: row.channelId, triggerMessageId: p.triggerMessageId, agentIds: p.pendingAgentIds });
        }
      }
      return (await get(row.id))!;
    },

    get,

    async listChannel(orgId: Id, channelId: Id): Promise<ChainBrake[]> {
      const rows = await db<BrakeRow[]>`${SELECT()} WHERE b.org_id = ${orgId} AND b.channel_id = ${channelId} ORDER BY b.created_at DESC LIMIT 30`;
      return Promise.all(rows.map(view));
    },

    async decisionsFor(orgId: Id, userId: Id, locale: ServerLocale = 'en'): Promise<DashboardDecision[]> {
      const rows = await db<BrakeRow[]>`${SELECT()} WHERE b.org_id = ${orgId} AND b.status = 'pending' AND c.payer_id = ${userId} ORDER BY b.created_at DESC LIMIT 20`;
      const out: DashboardDecision[] = [];
      for (const r of rows) {
        const b = await view(r);
        out.push({
          key: `chain_brake:${b.id}`,
          kind: 'chain_brake',
          title: renderServerMessage(locale, sm('card.chainBrake', { count: b.runCount })),
          detail: `${b.steps.map((s) => s.agentName).join(' → ')}${b.pendingAgentNames.length ? ` → ${b.pendingAgentNames.join(', ')}` : ''}`,
          link: `/chat/${b.channelId}`,
          createdAt: b.createdAt,
          projectId: null,
          ref: { brakeId: b.id, channelId: b.channelId, grant: String(b.grant) },
          from: b.pendingAgentNames.join(', ') || undefined,
        } as DashboardDecision);
      }
      return out;
    },

    // ---- settings (Settings → Agents) --------------------------------------------------------------

    async settings(orgId: Id): Promise<AgentChainSettings> {
      const rows = await db<{ channelId: Id | null; maxRuns: number; maxFiveHourPercent: number }[]>`
        SELECT channel_id, max_runs, max_five_hour_percent FROM agent_chain_settings WHERE org_id = ${orgId} ORDER BY updated_at`;
      const org = rows.find((r) => r.channelId === null);
      const chat = ctx.services.optional('chat');
      const channels: AgentChainSettings['channels'] = [];
      for (const r of rows) {
        if (!r.channelId) continue;
        const channel = chat ? await chat.getChannel(r.channelId).catch(() => null) : null;
        if (!channel || channel.orgId !== orgId) continue;
        channels.push({ channelId: r.channelId, channelName: channel.name, limits: { maxRuns: r.maxRuns, maxFiveHourPercent: r.maxFiveHourPercent } });
      }
      return { org: org ? { maxRuns: org.maxRuns, maxFiveHourPercent: org.maxFiveHourPercent } : { ...DEFAULT_AGENT_CHAIN_LIMITS }, orgIsDefault: !org, channels };
    },

    async saveSettings(orgId: Id, userId: Id, raw: unknown, q: Queryable = db): Promise<void> {
      const body = agentChainSettingsBodySchema.parse(raw);
      if (body.org) {
        await q`
          INSERT INTO agent_chain_settings (org_id, channel_id, max_runs, max_five_hour_percent, updated_by)
          VALUES (${orgId}, NULL, ${body.org.maxRuns}, ${body.org.maxFiveHourPercent}, ${userId})
          ON CONFLICT (org_id) WHERE channel_id IS NULL DO UPDATE SET
            max_runs = EXCLUDED.max_runs, max_five_hour_percent = EXCLUDED.max_five_hour_percent, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      }
      const chat = ctx.services.optional('chat');
      for (const c of body.channels ?? []) {
        if (!c.limits) {
          await q`DELETE FROM agent_chain_settings WHERE org_id = ${orgId} AND channel_id = ${c.channelId}`;
          continue;
        }
        const channel = chat ? await chat.getChannel(c.channelId).catch(() => null) : null;
        if (!channel || channel.orgId !== orgId) throw notFound(sm('channelNotFound'));
        await q`
          INSERT INTO agent_chain_settings (org_id, channel_id, max_runs, max_five_hour_percent, updated_by)
          VALUES (${orgId}, ${c.channelId}, ${c.limits.maxRuns}, ${c.limits.maxFiveHourPercent}, ${userId})
          ON CONFLICT (org_id, channel_id) WHERE channel_id IS NOT NULL DO UPDATE SET
            max_runs = EXCLUDED.max_runs, max_five_hour_percent = EXCLUDED.max_five_hour_percent, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      }
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: userId },
        action: 'agent.chain.settings.updated',
        target: orgId,
        data: { org: body.org ? { ...body.org } : null, channels: (body.channels ?? []).map((c) => ({ channelId: c.channelId, limits: c.limits ? { ...c.limits } : null })) },
      });
    },
  };
}

export type ChainBrakes = ReturnType<typeof createChainBrakes>;
