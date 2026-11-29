import {
  AUTONOMY_LEVELS,
  AUTONOMY_SCOPE_ORDER,
  AUTONOMY_SCOPES,
  AUTONOMY_SCOPE_FROM,
  autonomyLabel,
  autonomyLevelsFor,
  isValidTimeZone,
  permissionRuleLabel,
  resolveAutonomy,
  type AgentRunContext,
  type AutoDecisionEntry,
  type AutoDecisionsResponse,
  type AutonomyLevel,
  type AutonomyPlace,
  type AutonomyScope,
  type AutonomySetting,
  type AutonomyView,
  type EffectiveAutonomy,
  type Id,
  type PermissionRuleKind,
  type RunProvenance,
} from '@hive/contracts';
import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound } from '../../sdk.ts';
import { capabilitiesFor } from './policy.ts';

/**
 * PLQ-430 autonomy levels on the server: the stored values per scope (org → project → agent →
 * channel → automation → run), the effective level of a run (checked at every tool approval, so a
 * change on the run page applies to the next call), and the „Co Hive5 zdecydował za Ciebie” log.
 * The pure parts (cascade, what Auto allows) are in `packages/contracts/src/autonomy.ts`.
 *
 * Authority (D5, D25, D32): a value is set only by a signed-in person through the API. Everyone
 * sets their own value (it covers only their own runs, whose approvals they decide anyway); only an
 * admin — who may decide anyone's approvals — sets the value for everyone, an automation's value
 * and the org default. A run's own value: its acting person or an admin. No org-wide Full. Agents
 * have no tool or route to change a level.
 */

export const autonomyPlaceQuerySchema = z.object({
  projectId: z.string().uuid().optional(),
  agentId: z.string().uuid().optional(),
  channelId: z.string().uuid().optional(),
  automationId: z.string().uuid().optional(),
  runId: z.string().uuid().optional(),
});

export const autonomyUpdateSchema = z.object({
  scope: z.enum(AUTONOMY_SCOPES),
  scopeId: z.string().uuid('Niepoprawny identyfikator'),
  level: z.enum(AUTONOMY_LEVELS).nullable(),
  forEveryone: z.boolean().optional(),
});

export const autoDecisionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  before: z.string().datetime({ offset: true }).optional(),
  /** only today (the counter's „Zobacz”) */
  today: z.enum(['1', '0']).optional(),
  /** the browser's time zone, used when the profile has none */
  tz: z.string().max(64).optional(),
});

interface Viewer {
  userId: Id;
  isAdmin: boolean;
}

interface SettingRow {
  id: Id;
  orgId: Id;
  scope: AutonomyScope;
  scopeId: Id;
  userId: Id | null;
  level: AutonomyLevel;
  setBy: Id | null;
  setAt: Date | string;
  setByName?: string | null;
}

/** what the resolver needs of a run */
export interface AutonomyRun {
  id: Id;
  orgId: Id;
  agentId: Id;
  actingUserId: Id;
  context: AgentRunContext | null;
}

const iso = (v: Date | string): string => (v instanceof Date ? v.toISOString() : v);
const strId = (v: unknown): Id | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

function toSetting(r: SettingRow, scopeName?: string | null): AutonomySetting {
  return {
    id: r.id,
    orgId: r.orgId,
    scope: r.scope,
    scopeId: r.scopeId,
    userId: r.userId,
    level: r.level,
    setBy: r.setBy,
    setAt: iso(r.setAt),
    ...(scopeName !== undefined ? { scopeName } : {}),
    ...(r.setByName !== undefined ? { setByName: r.setByName } : {}),
  };
}

/** the scopes a run belongs to */
export function runPlace(run: AutonomyRun): AutonomyPlace {
  const c = run.context ?? {};
  return {
    org: run.orgId,
    project: strId(c.projectId),
    agent: run.agentId,
    channel: strId(c.channelId),
    automation: strId(c.automationId),
    run: run.id,
  };
}

/** the level picked when the run was started („Uruchom” with a level): stored in the run's context */
function startLevel(run: AutonomyRun): AutonomyLevel | null {
  const v = run.context?.['autonomyLevel'];
  return typeof v === 'string' && (AUTONOMY_LEVELS as readonly string[]).includes(v) ? (v as AutonomyLevel) : null;
}

/** the person started the run themselves (D25: rules and levels carry their own authority) */
export function runIsTrusted(run: AutonomyRun): boolean {
  const provenance = (run.context?.provenance ?? null) as RunProvenance | null;
  return capabilitiesFor(provenance, run.actingUserId).autoApproveTools;
}

export type Autonomy = ReturnType<typeof createAutonomy>;

export function createAutonomy(ctx: ModuleContext) {
  const { db } = ctx;

  async function rowsFor(orgId: Id, place: AutonomyPlace, userId: Id | null): Promise<SettingRow[]> {
    const ids = AUTONOMY_SCOPE_ORDER.map((s) => place[s]).filter((v): v is Id => typeof v === 'string');
    if (!ids.length) return [];
    return db<SettingRow[]>`
      SELECT s.*, COALESCE(NULLIF(u.name, ''), u.email) AS set_by_name
      FROM agent_autonomy_levels s LEFT JOIN users u ON u.id = s.set_by
      WHERE s.org_id = ${orgId} AND s.scope_id = ANY(${ids}::uuid[])
        AND (s.user_id IS NULL ${userId ? db`OR s.user_id = ${userId}` : db``})`;
  }

  /** display names of the scopes (project, agent, channel); automations and runs have none here */
  async function scopeNames(orgId: Id, place: AutonomyPlace): Promise<Partial<Record<AutonomyScope, string | null>>> {
    const out: Partial<Record<AutonomyScope, string | null>> = {};
    if (place.project) {
      const [p] = await db<{ name: string }[]>`SELECT name FROM projects WHERE id = ${place.project} AND org_id = ${orgId}`;
      out.project = p?.name ?? null;
    }
    if (place.agent) {
      const [a] = await db<{ name: string }[]>`SELECT name FROM agents WHERE id = ${place.agent} AND org_id = ${orgId}`;
      out.agent = a?.name ?? null;
    }
    if (place.channel) {
      const channel = await ctx.services
        .optional('chat')
        ?.getChannel(place.channel)
        .catch(() => null);
      out.channel = channel && channel.orgId === orgId ? channel.name : null;
    }
    return out;
  }

  function resolve(rows: readonly SettingRow[], names: Partial<Record<AutonomyScope, string | null>>, input: { userId: Id; place: AutonomyPlace; trusted: boolean }): EffectiveAutonomy {
    return resolveAutonomy(
      rows.map((r) => ({ id: r.id, scope: r.scope, scopeId: r.scopeId, userId: r.userId, level: r.level, scopeName: names[r.scope] ?? null })),
      input,
    );
  }

  /** the run's own value: a stored row, else the level picked at start */
  function withStartLevel(rows: SettingRow[], run: AutonomyRun): SettingRow[] {
    const level = startLevel(run);
    if (!level || rows.some((r) => r.scope === 'run')) return rows;
    return [...rows, { id: run.id, orgId: run.orgId, scope: 'run', scopeId: run.id, userId: null, level, setBy: run.actingUserId, setAt: new Date(0) }];
  }

  async function assertScope(orgId: Id, viewer: Viewer, update: z.infer<typeof autonomyUpdateSchema>): Promise<{ userId: Id | null }> {
    const { scope, scopeId } = update;
    if (update.level && !autonomyLevelsFor(scope).includes(update.level)) throw badRequest('Poziomu Full nie można ustawić dla całej organizacji');
    const everyone = Boolean(update.forEveryone);
    if (everyone && !viewer.isAdmin) throw forbidden('Poziom dla wszystkich ustawia tylko administrator');
    switch (scope) {
      case 'org':
        if (scopeId !== orgId) throw badRequest('Niepoprawna organizacja');
        return { userId: everyone ? null : viewer.userId };
      case 'project': {
        const [p] = await db<{ id: Id }[]>`SELECT id FROM projects WHERE id = ${scopeId} AND org_id = ${orgId}`;
        if (!p) throw notFound('Nie znaleziono projektu');
        return { userId: everyone ? null : viewer.userId };
      }
      case 'agent': {
        const [a] = await db<{ id: Id }[]>`SELECT id FROM agents WHERE id = ${scopeId} AND org_id = ${orgId}`;
        if (!a) throw notFound('Nie znaleziono agenta');
        return { userId: everyone ? null : viewer.userId };
      }
      case 'channel': {
        const chat = ctx.services.optional('chat');
        const channel = await chat?.getChannel(scopeId);
        if (!chat || !channel || channel.orgId !== orgId || !(await chat.canRead(viewer.userId, scopeId))) throw notFound('Nie znaleziono kanału');
        return { userId: everyone ? null : viewer.userId };
      }
      case 'automation':
        // runs of automations are not started by a person: only an admin decides for them (D25)
        if (!viewer.isAdmin) throw forbidden('Poziom autonomii automatyzacji ustawia tylko administrator');
        return { userId: null };
      case 'run': {
        const [r] = await db<{ orgId: Id; actingUserId: Id }[]>`SELECT org_id, acting_user_id FROM agent_runs WHERE id = ${scopeId}`;
        if (!r || r.orgId !== orgId) throw notFound('Nie znaleziono przebiegu');
        if (r.actingUserId !== viewer.userId && !viewer.isAdmin) throw forbidden('Poziom przebiegu ustawia osoba, w imieniu której działa agent, albo administrator');
        return { userId: null };
      }
      default: {
        const unknown: never = scope;
        throw badRequest(`Nieznany zakres: ${String(unknown)}`);
      }
    }
  }

  async function viewerTimeZone(userId: Id, fallback?: string): Promise<string> {
    const [u] = await db<{ timezone: string | null }[]>`SELECT timezone FROM users WHERE id = ${userId}`;
    // profile → the browser's zone (log page) → the server's zone (a self-hosted team's own clock)
    for (const tz of [u?.timezone, fallback, Intl.DateTimeFormat().resolvedOptions().timeZone]) if (tz && isValidTimeZone(tz)) return tz;
    return 'UTC';
  }

  async function startOfToday(tz: string): Promise<string> {
    const [row] = await db<{ since: Date }[]>`SELECT (date_trunc('day', now() AT TIME ZONE ${tz}) AT TIME ZONE ${tz}) AS since`;
    return iso(row!.since);
  }

  async function countSince(orgId: Id, userId: Id, since: string): Promise<number> {
    const [row] = await db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM agent_approvals
      WHERE org_id = ${orgId} AND acting_user_id = ${userId} AND status = 'approved' AND decided_by IS NULL
        AND (rule_id IS NOT NULL OR autonomy_level IS NOT NULL) AND decided_at >= ${since}`;
    return row?.n ?? 0;
  }

  return {
    /** The level of a run at the moment of a tool approval (cheap: one query + names only when set). */
    async forRun(run: AutonomyRun): Promise<{ effective: EffectiveAutonomy; label: string }> {
      const place = runPlace(run);
      const trusted = runIsTrusted(run);
      const rows = withStartLevel(await rowsFor(run.orgId, place, run.actingUserId), run);
      const names = rows.length ? await scopeNames(run.orgId, place) : {};
      const effective = resolve(rows, names, { userId: run.actingUserId, place, trusted });
      return { effective, label: autonomyLabel(effective) };
    },

    /** GET /autonomy — the effective level of a place for the viewer and what they may change there. */
    async view(orgId: Id, viewer: Viewer, query: z.infer<typeof autonomyPlaceQuerySchema>): Promise<AutonomyView> {
      let place: AutonomyPlace = { org: orgId };
      let trusted = true;
      let userId = viewer.userId;
      let run: AutonomyRun | null = null;
      if (query.runId) {
        const [r] = await db<AutonomyRun[]>`SELECT id, org_id, agent_id, acting_user_id, context FROM agent_runs WHERE id = ${query.runId}`;
        if (!r || r.orgId !== orgId) throw notFound('Nie znaleziono przebiegu');
        if (r.actingUserId !== viewer.userId && !viewer.isAdmin) throw notFound('Nie znaleziono przebiegu');
        run = r;
        place = runPlace(r);
        trusted = runIsTrusted(r);
        // the run's level is what its acting person gets
        userId = r.actingUserId;
      } else {
        place = {
          org: orgId,
          ...(query.projectId ? { project: query.projectId } : {}),
          ...(query.agentId ? { agent: query.agentId } : {}),
          ...(query.channelId ? { channel: query.channelId } : {}),
          ...(query.automationId ? { automation: query.automationId } : {}),
        };
        if (query.automationId) trusted = false;
      }
      let rows = await rowsFor(orgId, place, userId);
      if (run) rows = withStartLevel(rows, run);
      const names = await scopeNames(orgId, place);
      const effective = resolve(rows, names, { userId, place, trusted });
      const narrowest = AUTONOMY_SCOPE_ORDER.find((s) => place[s]);
      const editable: AutonomyView['editable'] =
        narrowest && (narrowest !== 'automation' || viewer.isAdmin)
          ? {
              scope: narrowest,
              scopeId: place[narrowest]!,
              levels: [...autonomyLevelsFor(narrowest)],
              canSetForEveryone: viewer.isAdmin && narrowest !== 'run' && narrowest !== 'automation',
              personal: narrowest !== 'run' && narrowest !== 'automation',
            }
          : null;
      return { effective, label: autonomyLabel(effective), settings: rows.map((r) => toSetting(r, names[r.scope] ?? null)), editable };
    },

    /** PUT /autonomy — set (or with `level: null` remove) a value. */
    async set(orgId: Id, viewer: Viewer, update: z.infer<typeof autonomyUpdateSchema>): Promise<AutonomySetting | null> {
      const { userId } = await assertScope(orgId, viewer, update);
      const userKey = userId ?? '00000000-0000-0000-0000-000000000000';
      if (update.level === null) {
        const [gone] = await db<SettingRow[]>`
          DELETE FROM agent_autonomy_levels
          WHERE org_id = ${orgId} AND scope = ${update.scope} AND scope_id = ${update.scopeId}
            AND COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid) = ${userKey}::uuid
          RETURNING *`;
        if (gone) {
          await ctx.audit({
            orgId,
            actor: { kind: 'user', id: viewer.userId },
            action: 'agent.autonomy.cleared',
            target: update.scopeId,
            data: { scope: update.scope, userId, level: gone.level },
          });
        }
        return null;
      }
      const [row] = await db<SettingRow[]>`
        INSERT INTO agent_autonomy_levels (org_id, scope, scope_id, user_id, level, set_by)
        VALUES (${orgId}, ${update.scope}, ${update.scopeId}, ${userId}, ${update.level}, ${viewer.userId})
        ON CONFLICT (org_id, scope, scope_id, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid))
        DO UPDATE SET level = EXCLUDED.level, set_by = EXCLUDED.set_by, set_at = now()
        RETURNING *`;
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: viewer.userId },
        action: 'agent.autonomy.set',
        target: update.scopeId,
        data: { scope: update.scope, userId, level: update.level },
      });
      return toSetting(row!);
    },

    /** „Co Hive5 zdecydował za Ciebie”: the viewer's tool calls allowed without asking (rules and levels). */
    async decisions(orgId: Id, viewer: Viewer, query: z.infer<typeof autoDecisionsQuerySchema>): Promise<AutoDecisionsResponse> {
      const timeZone = await viewerTimeZone(viewer.userId, query.tz);
      const since = await startOfToday(timeZone);
      const rows = await db<
        {
          id: Id;
          runId: Id;
          agentId: Id;
          agentName: string;
          title: string;
          tool: string | null;
          decidedAt: Date | string;
          ruleId: Id | null;
          ruleKind: PermissionRuleKind | null;
          rulePattern: string | null;
          autonomyLevel: 'auto' | 'full' | null;
          autonomySource: string | null;
          projectId: Id | null;
        }[]
      >`
        SELECT ap.id, ap.run_id, ap.agent_id, a.name AS agent_name, ap.title, ap.tool, ap.decided_at, ap.rule_id,
               pr.kind AS rule_kind, pr.pattern AS rule_pattern, ap.autonomy_level, ap.autonomy_source, r.context ->> 'projectId' AS project_id
        FROM agent_approvals ap
        JOIN agents a ON a.id = ap.agent_id
        JOIN agent_runs r ON r.id = ap.run_id
        LEFT JOIN agent_permission_rules pr ON pr.id = ap.rule_id
        WHERE ap.org_id = ${orgId} AND ap.acting_user_id = ${viewer.userId} AND ap.status = 'approved' AND ap.decided_by IS NULL
          AND (ap.rule_id IS NOT NULL OR ap.autonomy_level IS NOT NULL)
          ${query.today === '1' ? db`AND ap.decided_at >= ${since}` : db``}
          ${query.before ? db`AND ap.decided_at < ${query.before}` : db``}
        ORDER BY ap.decided_at DESC
        LIMIT ${query.limit}`;
      const entries: AutoDecisionEntry[] = rows.map((r) => ({
        approvalId: r.id,
        runId: r.runId,
        agentId: r.agentId,
        agentName: r.agentName,
        title: r.title,
        tool: r.tool,
        decidedAt: iso(r.decidedAt),
        via: r.autonomyLevel ? 'autonomy' : 'rule',
        reason: r.autonomyLevel
          ? `poziom autonomii ${r.autonomyLevel === 'full' ? 'Full' : 'Auto'}`
          : r.ruleKind && r.rulePattern
            ? permissionRuleLabel({ kind: r.ruleKind, pattern: r.rulePattern })
            : 'reguła „Zawsze pozwalaj”',
        level: r.autonomyLevel,
        source: r.autonomySource,
        ruleId: r.ruleId,
        projectId: r.projectId,
      }));
      return { entries, today: { count: await countSince(orgId, viewer.userId, since), since, timeZone } };
    },

    /** the dashboard / status bar counter „Hive5 zdecydował dziś za Ciebie N razy” */
    async today(orgId: Id, userId: Id): Promise<{ today: number; since: string }> {
      const since = await startOfToday(await viewerTimeZone(userId));
      return { today: await countSince(orgId, userId, since), since };
    },
  };
}

/** „z projektu Hive5” — what the audit line and the log say about where a level came from */
export function autonomySourceText(effective: EffectiveAutonomy): string | null {
  if (!effective.source) return null;
  const from = AUTONOMY_SCOPE_FROM[effective.source.scope];
  const name = effective.source.scopeName;
  return (name ? `${from} ${effective.source.scope === 'channel' ? `#${name}` : name}` : from).slice(0, 300);
}
