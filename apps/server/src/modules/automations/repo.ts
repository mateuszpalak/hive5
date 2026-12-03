import type { Id, JsonObject, RunnerHold, RunProvenance } from '@hive/contracts';
import { parseRunnerHold } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import type { AutomationActionDef, AutomationDef, AutomationRunRecord, AutomationRunStatus, AutomationTriggerDef, RunStep, RunTriggerKind } from './types.ts';

interface AutomationRow {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  dedupeKey: string;
  ownerId: Id;
  createdBy: Id | null;
  catalogSlug: string | null;
  lastRunAt: string | null;
  lastStatus: AutomationRunStatus | null;
  configMissing: string[] | null;
  runWhere: string | null;
  createdAt: string;
  updatedAt: string;
}

const AUTOMATION_COLS = `id, org_id, project_id, name, description, enabled, trigger, actions, dedupe_key, owner_id, created_by,
  catalog_slug, last_run_at, last_status, config_missing, run_where, created_at, updated_at`;

export function toAutomation(row: AutomationRow): AutomationDef {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    trigger: row.trigger,
    actions: row.actions,
    dedupeKey: row.dedupeKey,
    ownerId: row.ownerId,
    createdBy: row.createdBy,
    catalogSlug: row.catalogSlug,
    lastRunAt: row.lastRunAt,
    lastStatus: row.lastStatus,
    configMissing: row.configMissing ?? [],
    runWhere: row.runWhere ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function triggerColumns(trigger: AutomationTriggerDef): { triggerKind: string; triggerSource: string | null; triggerEvent: string | null } {
  return {
    triggerKind: trigger.kind,
    triggerSource: trigger.kind === 'webhook' || trigger.kind === 'poll' ? trigger.source : null,
    triggerEvent: trigger.kind === 'schedule' ? null : trigger.event,
  };
}

export interface AutomationWrite {
  orgId: Id;
  projectId: Id | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: AutomationTriggerDef;
  actions: AutomationActionDef[];
  dedupeKey: string;
  ownerId: Id;
  createdBy: Id | null;
  catalogSlug: string | null;
  /** PLQ-574: null = any online device of the owner */
  runWhere?: string | null;
}

export class AutomationsRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async insert(input: AutomationWrite): Promise<AutomationDef> {
    const db = this.#db;
    const t = triggerColumns(input.trigger);
    const [row] = await db<AutomationRow[]>`
      INSERT INTO automations (org_id, project_id, name, description, enabled, trigger, trigger_kind, trigger_source, trigger_event,
        actions, dedupe_key, owner_id, created_by, catalog_slug, run_where)
      VALUES (${input.orgId}, ${input.projectId}, ${input.name}, ${input.description}, ${input.enabled}, ${db.json(input.trigger as never)},
        ${t.triggerKind}, ${t.triggerSource}, ${t.triggerEvent}, ${db.json(input.actions as never)}, ${input.dedupeKey}, ${input.ownerId},
        ${input.createdBy}, ${input.catalogSlug}, ${input.runWhere ?? null})
      RETURNING ${db.unsafe(AUTOMATION_COLS)}`;
    return toAutomation(row!);
  }

  async update(id: Id, patch: Partial<Omit<AutomationWrite, 'orgId' | 'createdBy' | 'catalogSlug'>>): Promise<AutomationDef | null> {
    const db = this.#db;
    const set: Record<string, unknown> = {};
    if (patch.name !== undefined) set['name'] = patch.name;
    if (patch.description !== undefined) set['description'] = patch.description;
    if (patch.projectId !== undefined) set['projectId'] = patch.projectId;
    if (patch.enabled !== undefined) set['enabled'] = patch.enabled;
    if (patch.dedupeKey !== undefined) set['dedupeKey'] = patch.dedupeKey;
    if (patch.ownerId !== undefined) set['ownerId'] = patch.ownerId;
    if (patch.runWhere !== undefined) set['runWhere'] = patch.runWhere;
    if (patch.actions !== undefined) set['actions'] = db.json(patch.actions as never);
    if (patch.trigger !== undefined) {
      set['trigger'] = db.json(patch.trigger as never);
      Object.assign(set, triggerColumns(patch.trigger));
    }
    if (Object.keys(set).length === 0) return this.get(id);
    // the scheduler is not responsible for ticks of a disabled period or of a replaced schedule
    if (patch.enabled === true) await db`UPDATE automations SET schedule_anchor = now() WHERE id = ${id} AND NOT enabled`;
    if (patch.trigger !== undefined) await db`UPDATE automations SET schedule_anchor = now() WHERE id = ${id} AND trigger IS DISTINCT FROM ${db.json(patch.trigger as never)}`;
    const [row] = await db<AutomationRow[]>`
      UPDATE automations SET ${db(set as Record<string, never>)} WHERE id = ${id} RETURNING ${db.unsafe(AUTOMATION_COLS)}`;
    return row ? toAutomation(row) : null;
  }

  /** PLQ-574 (D60, b2): "Where to run" for automatic starts (null = any online device of the owner) */
  async setRunWhere(id: Id, runWhere: string | null): Promise<AutomationDef | null> {
    const [row] = await this.#db<AutomationRow[]>`
      UPDATE automations SET run_where = ${runWhere} WHERE id = ${id} RETURNING ${this.#db.unsafe(AUTOMATION_COLS)}`;
    return row ? toAutomation(row) : null;
  }

  /** labels of required marketplace settings that are still empty ([] = configured) */
  async setConfigMissing(id: Id, missing: string[]): Promise<void> {
    await this.#db`UPDATE automations SET config_missing = ${this.#db.json(missing as never)} WHERE id = ${id}`;
  }

  async get(id: Id): Promise<AutomationDef | null> {
    const [row] = await this.#db<AutomationRow[]>`SELECT ${this.#db.unsafe(AUTOMATION_COLS)} FROM automations WHERE id = ${id}`;
    return row ? toAutomation(row) : null;
  }

  async list(orgId: Id): Promise<AutomationDef[]> {
    const rows = await this.#db<AutomationRow[]>`
      SELECT ${this.#db.unsafe(AUTOMATION_COLS)} FROM automations WHERE org_id = ${orgId} ORDER BY created_at DESC`;
    return rows.map(toAutomation);
  }

  async listEnabledSchedules(): Promise<AutomationDef[]> {
    const rows = await this.#db<AutomationRow[]>`
      SELECT ${this.#db.unsafe(AUTOMATION_COLS)} FROM automations WHERE enabled AND trigger_kind = 'schedule'`;
    return rows.map(toAutomation);
  }

  /** Enabled automations whose trigger kind/source matches; event-name wildcards are checked by the caller. */
  async listCandidates(orgId: Id, kind: 'webhook' | 'event', source: string | null): Promise<AutomationDef[]> {
    const db = this.#db;
    const rows = await db<AutomationRow[]>`
      SELECT ${db.unsafe(AUTOMATION_COLS)} FROM automations
      WHERE org_id = ${orgId} AND enabled AND trigger_kind = ${kind}
        ${kind === 'webhook' ? db`AND trigger_source = ${source ?? ''}` : db``}
      ORDER BY created_at`;
    return rows.map(toAutomation);
  }

  /** Distinct event types that have at least one enabled event automation (cheap pre-filter). */
  async enabledEventTypes(): Promise<string[]> {
    const rows = await this.#db<{ triggerEvent: string }[]>`
      SELECT DISTINCT trigger_event FROM automations WHERE enabled AND trigger_kind = 'event' AND trigger_event IS NOT NULL`;
    return rows.map((r) => r.triggerEvent);
  }

  async delete(id: Id): Promise<boolean> {
    const res = await this.#db`DELETE FROM automations WHERE id = ${id}`;
    return res.count > 0;
  }

  /** Atomically claim a schedule slot. Returns false when another instance/tick already fired it. */
  async claimSlot(id: Id, slot: Date): Promise<boolean> {
    const iso = slot.toISOString();
    const res = await this.#db`
      UPDATE automations SET last_fired_slot = ${iso}
      WHERE id = ${id} AND enabled AND (last_fired_slot IS NULL OR last_fired_slot < ${iso})`;
    return res.count > 0;
  }

  /** Start of the not-yet-handled schedule period: max(last fired slot, anchor). */
  async scheduleAnchor(id: Id): Promise<Date | null> {
    const [row] = await this.#db<{ since: Date | null }[]>`
      SELECT greatest(last_fired_slot, schedule_anchor) AS since FROM automations WHERE id = ${id}`;
    return row?.since ? new Date(row.since) : null;
  }

  async markRun(id: Id, status: AutomationRunStatus): Promise<AutomationDef | null> {
    const [row] = await this.#db<AutomationRow[]>`
      UPDATE automations SET last_run_at = now(), last_status = ${status} WHERE id = ${id} RETURNING ${this.#db.unsafe(AUTOMATION_COLS)}`;
    return row ? toAutomation(row) : null;
  }
}

// ---------------------------------------------------------------------------------------------
// Runs
// ---------------------------------------------------------------------------------------------

interface RunRow {
  id: Id;
  automationId: Id;
  orgId: Id;
  status: AutomationRunStatus;
  triggerKind: RunTriggerKind;
  triggerEvent: string | null;
  triggerPayload: JsonObject;
  dedupeKey: string | null;
  steps: RunStep[];
  output: JsonObject | null;
  error: string | null;
  repeatCount: number;
  lastRepeatAt: string | null;
  startedAt: string;
  finishedAt: string | null;
  provenance: RunProvenance | null;
  runnerHold: unknown;
}

const RUN_COLS = `id, automation_id, org_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, steps, output, error,
  repeat_count, last_repeat_at, started_at, finished_at, provenance, runner_hold`;

const toRun = (r: RunRow): AutomationRunRecord => ({ ...r, provenance: r.provenance ?? null, runnerHold: parseRunnerHold(r.runnerHold) });

export class RunsRepo {
  readonly #db: Queryable;
  constructor(db: Queryable) {
    this.#db = db;
  }

  async start(input: {
    automationId: Id;
    orgId: Id;
    triggerKind: RunTriggerKind;
    triggerEvent: string | null;
    payload: JsonObject;
    dedupeKey: string | null;
    provenance?: RunProvenance | null;
  }): Promise<AutomationRunRecord> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      INSERT INTO automation_runs (automation_id, org_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, provenance)
      VALUES (${input.automationId}, ${input.orgId}, 'running', ${input.triggerKind}, ${input.triggerEvent}, ${db.json(input.payload as never)}, ${input.dedupeKey},
              ${input.provenance ? db.json(input.provenance as never) : null})
      RETURNING ${db.unsafe(RUN_COLS)}`;
    return toRun(row!);
  }

  /**
   * Insert a running run unless an equivalent one (same dedupe key) is running or succeeded:
   * atomic thanks to the partial unique index (concurrent webhook retries cannot both win).
   * A duplicate is recorded as a finished "no_changes" run.
   */
  async startDeduped(input: {
    automationId: Id;
    orgId: Id;
    triggerKind: RunTriggerKind;
    triggerEvent: string | null;
    payload: JsonObject;
    dedupeKey: string;
    provenance?: RunProvenance | null;
  }): Promise<{ run: AutomationRunRecord; duplicate: boolean }> {
    const db = this.#db;
    const prov = input.provenance ? db.json(input.provenance as never) : null;
    const [row] = await db<RunRow[]>`
      INSERT INTO automation_runs (automation_id, org_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, provenance)
      VALUES (${input.automationId}, ${input.orgId}, 'running', ${input.triggerKind}, ${input.triggerEvent}, ${db.json(input.payload as never)}, ${input.dedupeKey}, ${prov})
      ON CONFLICT (automation_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('running', 'succeeded', 'waiting') DO NOTHING
      RETURNING ${db.unsafe(RUN_COLS)}`;
    if (row) return { run: toRun(row), duplicate: false };
    const [dup] = await db<RunRow[]>`
      INSERT INTO automation_runs (automation_id, org_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, steps, output, finished_at, provenance)
      VALUES (${input.automationId}, ${input.orgId}, 'no_changes', ${input.triggerKind}, ${input.triggerEvent}, ${db.json(input.payload as never)}, ${input.dedupeKey},
              '[]'::jsonb, ${db.json({ reason: 'duplicate', message: 'This event was already handled' } as never)}, now(), ${prov})
      RETURNING ${db.unsafe(RUN_COLS)}`;
    return { run: toRun(dup!), duplicate: true };
  }

  async finish(id: Id, input: { status: Exclude<AutomationRunStatus, 'running'>; steps: RunStep[]; output: JsonObject | null; error: string | null }): Promise<AutomationRunRecord> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET status = ${input.status}, steps = ${db.json(input.steps as never)},
        output = ${input.output === null ? null : db.json(input.output as never)}, error = ${input.error}, finished_at = now()
      WHERE id = ${id} RETURNING ${db.unsafe(RUN_COLS)}`;
    return toRun(row!);
  }

  /**
   * PLQ-574 (D60, a1): park a run without a runner: `waiting` (for the owner's device, up to the
   * hold's deadline) or `blocked`. A waiting run has not executed any action yet.
   */
  async hold(id: Id, hold: RunnerHold, error: string | null): Promise<AutomationRunRecord> {
    const db = this.#db;
    const status = hold.state === 'waiting' ? 'waiting' : 'blocked';
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET status = ${status}, runner_hold = ${db.json(hold as never)}, error = ${error},
        finished_at = ${status === 'blocked' ? db`now()` : null}
      WHERE id = ${id} RETURNING ${db.unsafe(RUN_COLS)}`;
    return toRun(row!);
  }

  /** a waiting run starts now (its device came online): `running` again, the hold is cleared */
  async unhold(id: Id): Promise<AutomationRunRecord | null> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET status = 'running', runner_hold = NULL, error = NULL, finished_at = NULL
      WHERE id = ${id} AND status = 'waiting' RETURNING ${db.unsafe(RUN_COLS)}`;
    return row ? toRun(row) : null;
  }

  /** the oldest run of the automation that waits for a device (a newer schedule occurrence folds into it) */
  async waitingOf(automationId: Id): Promise<AutomationRunRecord | null> {
    const [row] = await this.#db<RunRow[]>`
      SELECT ${this.#db.unsafe(RUN_COLS)} FROM automation_runs WHERE automation_id = ${automationId} AND status = 'waiting'
      ORDER BY started_at LIMIT 1`;
    return row ? toRun(row) : null;
  }

  /** a missed schedule occurrence folded into a waiting run (`repeat_count`, the hold's `coalesced`) */
  async foldInto(id: Id): Promise<AutomationRunRecord | null> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET repeat_count = repeat_count + 1, last_repeat_at = now(),
        runner_hold = jsonb_set(runner_hold, '{coalesced}', to_jsonb(coalesce((runner_hold->>'coalesced')::int, 0) + 1))
      WHERE id = ${id} AND status = 'waiting' RETURNING ${db.unsafe(RUN_COLS)}`;
    return row ? toRun(row) : null;
  }

  /** waiting runs, optionally of automations owned by `ownerId` in `orgId` (oldest first) */
  async waiting(opts: { orgId?: Id; ownerId?: Id } = {}): Promise<AutomationRunRecord[]> {
    const db = this.#db;
    const rows = await db<RunRow[]>`
      SELECT ${db.unsafe(
        RUN_COLS.split(',')
          .map((c) => `r.${c.trim()}`)
          .join(', '),
      )}
      FROM automation_runs r JOIN automations a ON a.id = r.automation_id
      WHERE r.status = 'waiting'
        ${opts.orgId ? db`AND r.org_id = ${opts.orgId}` : db``}
        ${opts.ownerId ? db`AND a.owner_id = ${opts.ownerId}` : db``}
      ORDER BY r.started_at`;
    return rows.map(toRun);
  }

  async get(id: Id): Promise<AutomationRunRecord | null> {
    const [row] = await this.#db<RunRow[]>`SELECT ${this.#db.unsafe(RUN_COLS)} FROM automation_runs WHERE id = ${id}`;
    return row ? toRun(row) : null;
  }

  async list(automationId: Id, opts: { limit: number; before?: string | undefined }): Promise<AutomationRunRecord[]> {
    const db = this.#db;
    const rows = await db<RunRow[]>`
      SELECT ${db.unsafe(RUN_COLS)} FROM automation_runs
      WHERE automation_id = ${automationId} ${opts.before ? db`AND started_at < ${opts.before}` : db``}
      ORDER BY started_at DESC LIMIT ${opts.limit}`;
    return rows.map(toRun);
  }

  async latest(automationId: Id): Promise<AutomationRunRecord | null> {
    const [row] = await this.#db<RunRow[]>`
      SELECT ${this.#db.unsafe(RUN_COLS)} FROM automation_runs WHERE automation_id = ${automationId} AND status <> 'running'
      ORDER BY started_at DESC LIMIT 1`;
    return row ? toRun(row) : null;
  }

  /** Collapse a "no changes" run into the previous one (bump counter) instead of a new row. */
  async bumpRepeat(id: Id): Promise<AutomationRunRecord> {
    const [row] = await this.#db<RunRow[]>`
      UPDATE automation_runs SET repeat_count = repeat_count + 1, last_repeat_at = now(), finished_at = now()
      WHERE id = ${id} RETURNING ${this.#db.unsafe(RUN_COLS)}`;
    return toRun(row!);
  }

  async deleteRun(id: Id): Promise<void> {
    await this.#db`DELETE FROM automation_runs WHERE id = ${id}`;
  }

  /** Runs left `running` by a crash/restart are marked failed on boot. */
  async failStale(): Promise<number> {
    const res = await this.#db`
      UPDATE automation_runs SET status = 'failed', error = 'Stopped (server restart)', finished_at = now() WHERE status = 'running'`;
    return res.count;
  }

  /** Keep the history bounded per automation. */
  async prune(automationId: Id, keep = 500): Promise<void> {
    await this.#db`
      DELETE FROM automation_runs WHERE automation_id = ${automationId} AND id NOT IN (
        SELECT id FROM automation_runs WHERE automation_id = ${automationId} ORDER BY started_at DESC LIMIT ${keep})`;
  }
}
