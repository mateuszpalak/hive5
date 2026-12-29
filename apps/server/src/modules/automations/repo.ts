import type { CatalogDefinition } from './catalog-merge.ts';
import type { Id, JsonObject, RunnerHold, RunProvenance } from '@hive/contracts';
import { parseRunnerHold, withoutConversationTranscripts } from '@hive/contracts';
import type { JsonColumnLog, Queryable } from '../../sdk.ts';
import { STORED_DEFINITION_INVALID, storedDefinition, storedSteps } from './stored-json.ts';
import type { AutomationActionDef, AutomationDef, AutomationRunRecord, AutomationRunStatus, AutomationTriggerDef, OwnedRunRecord, RunStep, RunTriggerKind } from './types.ts';

interface AutomationRow {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: unknown;
  actions: unknown;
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

const DISABLED_TRIGGER: AutomationTriggerDef = { kind: 'schedule', cron: '' };

export function toAutomation(row: AutomationRow, log: JsonColumnLog): AutomationDef {
  const definition = storedDefinition(row, log, row.id);
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    name: row.name,
    description: row.description,
    enabled: definition ? row.enabled : false,
    trigger: definition?.trigger ?? DISABLED_TRIGGER,
    actions: definition?.actions ?? [],
    dedupeKey: row.dedupeKey,
    ownerId: row.ownerId,
    createdBy: row.createdBy,
    catalogSlug: row.catalogSlug,
    lastRunAt: row.lastRunAt,
    lastStatus: row.lastStatus,
    configMissing: definition ? (row.configMissing ?? []) : [...(row.configMissing ?? []), STORED_DEFINITION_INVALID],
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
  runWhere?: string | null;
}

export class AutomationsRepo {
  readonly #db: Queryable;
  readonly #log: JsonColumnLog;
  constructor(db: Queryable, log: JsonColumnLog) {
    this.#db = db;
    this.#log = log;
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
    return toAutomation(row!, this.#log);
  }

  async update(id: Id, patch: Partial<Omit<AutomationWrite, 'orgId' | 'createdBy' | 'catalogSlug'>> & { configMissing?: string[] }): Promise<AutomationDef | null> {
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
    if (patch.configMissing !== undefined) set['configMissing'] = db.json(patch.configMissing as never);
    if (patch.trigger !== undefined) {
      set['trigger'] = db.json(patch.trigger as never);
      Object.assign(set, triggerColumns(patch.trigger));
    }
    if (Object.keys(set).length === 0) return this.get(id);
    if (patch.enabled === true) await db`UPDATE automations SET schedule_anchor = now() WHERE id = ${id} AND NOT enabled`;
    if (patch.trigger !== undefined) await db`UPDATE automations SET schedule_anchor = now() WHERE id = ${id} AND trigger IS DISTINCT FROM ${db.json(patch.trigger as never)}`;
    const [row] = await db<AutomationRow[]>`
      UPDATE automations SET ${db(set as Record<string, never>)} WHERE id = ${id} RETURNING ${db.unsafe(AUTOMATION_COLS)}`;
    return row ? toAutomation(row, this.#log) : null;
  }

  async setRunWhere(id: Id, runWhere: string | null): Promise<AutomationDef | null> {
    const [row] = await this.#db<AutomationRow[]>`
      UPDATE automations SET run_where = ${runWhere} WHERE id = ${id} RETURNING ${this.#db.unsafe(AUTOMATION_COLS)}`;
    return row ? toAutomation(row, this.#log) : null;
  }

  async setCatalogState(id: Id, state: { missing: string[]; base: CatalogDefinition }): Promise<void> {
    const db = this.#db;
    await db`UPDATE automations SET config_missing = ${db.json(state.missing as never)}, catalog_base = ${db.json(state.base as never)} WHERE id = ${id}`;
  }

  async catalogBase(id: Id): Promise<CatalogDefinition | null> {
    const [row] = await this.#db<{ catalogBase: CatalogDefinition | null }[]>`SELECT catalog_base FROM automations WHERE id = ${id}`;
    return row?.catalogBase ?? null;
  }

  async fillCatalogBase(id: Id, base: CatalogDefinition): Promise<void> {
    await this.#db`UPDATE automations SET catalog_base = ${this.#db.json(base as never)} WHERE id = ${id} AND catalog_base IS NULL`;
  }

  async get(id: Id): Promise<AutomationDef | null> {
    const [row] = await this.#db<AutomationRow[]>`SELECT ${this.#db.unsafe(AUTOMATION_COLS)} FROM automations WHERE id = ${id}`;
    return row ? toAutomation(row, this.#log) : null;
  }

  async list(orgId: Id): Promise<AutomationDef[]> {
    const rows = await this.#db<AutomationRow[]>`
      SELECT ${this.#db.unsafe(AUTOMATION_COLS)} FROM automations WHERE org_id = ${orgId} ORDER BY created_at DESC`;
    return rows.map((r) => toAutomation(r, this.#log));
  }

  async listEnabledSchedules(): Promise<AutomationDef[]> {
    const rows = await this.#db<AutomationRow[]>`
      SELECT ${this.#db.unsafe(AUTOMATION_COLS)} FROM automations WHERE enabled AND trigger_kind = 'schedule'`;
    return rows.map((r) => toAutomation(r, this.#log));
  }

  async listCandidates(orgId: Id, kind: 'webhook' | 'event', source: string | null): Promise<AutomationDef[]> {
    const db = this.#db;
    const rows = await db<AutomationRow[]>`
      SELECT ${db.unsafe(AUTOMATION_COLS)} FROM automations
      WHERE org_id = ${orgId} AND enabled AND trigger_kind = ${kind}
        ${kind === 'webhook' ? db`AND trigger_source = ${source ?? ''}` : db``}
      ORDER BY created_at`;
    return rows.map((r) => toAutomation(r, this.#log));
  }

  async enabledEventTypes(): Promise<string[]> {
    const rows = await this.#db<{ triggerEvent: string }[]>`
      SELECT DISTINCT trigger_event FROM automations WHERE enabled AND trigger_kind = 'event' AND trigger_event IS NOT NULL`;
    return rows.map((r) => r.triggerEvent);
  }

  async delete(id: Id): Promise<boolean> {
    const res = await this.#db`DELETE FROM automations WHERE id = ${id}`;
    return res.count > 0;
  }

  async claimSlot(id: Id, slot: Date): Promise<boolean> {
    const iso = slot.toISOString();
    const res = await this.#db`
      UPDATE automations SET last_fired_slot = ${iso}
      WHERE id = ${id} AND enabled AND (last_fired_slot IS NULL OR last_fired_slot < ${iso})`;
    return res.count > 0;
  }

  async scheduleAnchor(id: Id): Promise<Date | null> {
    const [row] = await this.#db<{ since: Date | null }[]>`
      SELECT greatest(last_fired_slot, schedule_anchor) AS since FROM automations WHERE id = ${id}`;
    return row?.since ? new Date(row.since) : null;
  }

  async markRun(id: Id, status: AutomationRunStatus): Promise<AutomationDef | null> {
    const [row] = await this.#db<AutomationRow[]>`
      UPDATE automations SET last_run_at = now(), last_status = ${status} WHERE id = ${id} RETURNING ${this.#db.unsafe(AUTOMATION_COLS)}`;
    return row ? toAutomation(row, this.#log) : null;
  }
}

interface RunRow {
  id: Id;
  automationId: Id;
  orgId: Id;
  ownerId: Id | null;
  status: AutomationRunStatus;
  triggerKind: RunTriggerKind;
  triggerEvent: string | null;
  triggerPayload: JsonObject;
  dedupeKey: string | null;
  steps: unknown;
  output: JsonObject | null;
  error: string | null;
  repeatCount: number;
  lastRepeatAt: string | null;
  startedAt: string;
  finishedAt: string | null;
  provenance: RunProvenance | null;
  runnerHold: unknown;
}

const RUN_COLS = `id, automation_id, org_id, owner_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, steps, output, error,
  repeat_count, last_repeat_at, started_at, finished_at, provenance, runner_hold`;

const toRun = (r: RunRow, log: JsonColumnLog): OwnedRunRecord => ({
  ...r,
  triggerPayload: withoutConversationTranscripts(r.triggerPayload),
  steps: storedSteps(r.steps, log, r.id),
  provenance: r.provenance ?? null,
  runnerHold: parseRunnerHold(r.runnerHold),
});

export class RunsRepo {
  readonly #db: Queryable;
  readonly #log: JsonColumnLog;
  constructor(db: Queryable, log: JsonColumnLog) {
    this.#db = db;
    this.#log = log;
  }

  async start(input: {
    automationId: Id;
    orgId: Id;
    ownerId: Id;
    triggerKind: RunTriggerKind;
    triggerEvent: string | null;
    payload: JsonObject;
    dedupeKey: string | null;
    provenance?: RunProvenance | null;
  }): Promise<AutomationRunRecord> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      INSERT INTO automation_runs (automation_id, org_id, owner_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, provenance)
      VALUES (${input.automationId}, ${input.orgId}, ${input.ownerId}, 'running', ${input.triggerKind}, ${input.triggerEvent}, ${db.json(input.payload as never)}, ${input.dedupeKey},
              ${input.provenance ? db.json(input.provenance as never) : null})
      RETURNING ${db.unsafe(RUN_COLS)}`;
    return toRun(row!, this.#log);
  }

  async startDeduped(input: {
    automationId: Id;
    orgId: Id;
    ownerId: Id;
    triggerKind: RunTriggerKind;
    triggerEvent: string | null;
    payload: JsonObject;
    dedupeKey: string;
    provenance?: RunProvenance | null;
  }): Promise<{ run: AutomationRunRecord; duplicate: boolean }> {
    const db = this.#db;
    const prov = input.provenance ? db.json(input.provenance as never) : null;
    const [row] = await db<RunRow[]>`
      INSERT INTO automation_runs (automation_id, org_id, owner_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, provenance)
      VALUES (${input.automationId}, ${input.orgId}, ${input.ownerId}, 'running', ${input.triggerKind}, ${input.triggerEvent}, ${db.json(input.payload as never)}, ${input.dedupeKey}, ${prov})
      ON CONFLICT (automation_id, dedupe_key) WHERE dedupe_key IS NOT NULL AND status IN ('running', 'succeeded', 'waiting') DO NOTHING
      RETURNING ${db.unsafe(RUN_COLS)}`;
    if (row) return { run: toRun(row, this.#log), duplicate: false };
    const [dup] = await db<RunRow[]>`
      INSERT INTO automation_runs (automation_id, org_id, owner_id, status, trigger_kind, trigger_event, trigger_payload, dedupe_key, steps, output, finished_at, provenance)
      VALUES (${input.automationId}, ${input.orgId}, ${input.ownerId}, 'no_changes', ${input.triggerKind}, ${input.triggerEvent}, ${db.json(input.payload as never)}, ${input.dedupeKey},
              '[]'::jsonb, ${db.json({ reason: 'duplicate', message: 'This event was already handled' } as never)}, now(), ${prov})
      RETURNING ${db.unsafe(RUN_COLS)}`;
    return { run: toRun(dup!, this.#log), duplicate: true };
  }

  async finish(id: Id, input: { status: Exclude<AutomationRunStatus, 'running'>; steps: RunStep[]; output: JsonObject | null; error: string | null }): Promise<AutomationRunRecord> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET status = ${input.status}, steps = ${db.json(input.steps as never)},
        output = ${input.output === null ? null : db.json(input.output as never)}, error = ${input.error}, finished_at = now()
      WHERE id = ${id} RETURNING ${db.unsafe(RUN_COLS)}`;
    return toRun(row!, this.#log);
  }

  async hold(id: Id, hold: RunnerHold, error: string | null): Promise<AutomationRunRecord> {
    const db = this.#db;
    const status = hold.state === 'waiting' ? 'waiting' : 'blocked';
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET status = ${status}, runner_hold = ${db.json(hold as never)}, error = ${error},
        finished_at = ${status === 'blocked' ? db`now()` : null}
      WHERE id = ${id} RETURNING ${db.unsafe(RUN_COLS)}`;
    return toRun(row!, this.#log);
  }

  async unhold(id: Id, ownerId: Id): Promise<AutomationRunRecord | null> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET status = 'running', owner_id = ${ownerId}, runner_hold = NULL, error = NULL, finished_at = NULL
      WHERE id = ${id} AND status = 'waiting' RETURNING ${db.unsafe(RUN_COLS)}`;
    return row ? toRun(row, this.#log) : null;
  }

  async waitingOf(automationId: Id): Promise<AutomationRunRecord | null> {
    const [row] = await this.#db<RunRow[]>`
      SELECT ${this.#db.unsafe(RUN_COLS)} FROM automation_runs WHERE automation_id = ${automationId} AND status = 'waiting'
      ORDER BY started_at LIMIT 1`;
    return row ? toRun(row, this.#log) : null;
  }

  async foldInto(id: Id): Promise<AutomationRunRecord | null> {
    const db = this.#db;
    const [row] = await db<RunRow[]>`
      UPDATE automation_runs SET repeat_count = repeat_count + 1, last_repeat_at = now(),
        runner_hold = jsonb_set(runner_hold, '{coalesced}', to_jsonb(coalesce((runner_hold->>'coalesced')::int, 0) + 1))
      WHERE id = ${id} AND status = 'waiting' RETURNING ${db.unsafe(RUN_COLS)}`;
    return row ? toRun(row, this.#log) : null;
  }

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
    return rows.map((r) => toRun(r, this.#log));
  }

  async get(id: Id): Promise<OwnedRunRecord | null> {
    const [row] = await this.#db<RunRow[]>`SELECT ${this.#db.unsafe(RUN_COLS)} FROM automation_runs WHERE id = ${id}`;
    return row ? toRun(row, this.#log) : null;
  }

  async list(automationId: Id, opts: { limit: number; before?: string | undefined }): Promise<OwnedRunRecord[]> {
    const db = this.#db;
    const rows = await db<RunRow[]>`
      SELECT ${db.unsafe(RUN_COLS)} FROM automation_runs
      WHERE automation_id = ${automationId} ${opts.before ? db`AND started_at < ${opts.before}` : db``}
      ORDER BY started_at DESC LIMIT ${opts.limit}`;
    return rows.map((r) => toRun(r, this.#log));
  }

  async latest(automationId: Id): Promise<AutomationRunRecord | null> {
    const [row] = await this.#db<RunRow[]>`
      SELECT ${this.#db.unsafe(RUN_COLS)} FROM automation_runs WHERE automation_id = ${automationId} AND status <> 'running'
      ORDER BY started_at DESC LIMIT 1`;
    return row ? toRun(row, this.#log) : null;
  }

  async bumpRepeat(id: Id): Promise<AutomationRunRecord> {
    const [row] = await this.#db<RunRow[]>`
      UPDATE automation_runs SET repeat_count = repeat_count + 1, last_repeat_at = now(), finished_at = now()
      WHERE id = ${id} RETURNING ${this.#db.unsafe(RUN_COLS)}`;
    return toRun(row!, this.#log);
  }

  async deleteRun(id: Id): Promise<void> {
    await this.#db`DELETE FROM automation_runs WHERE id = ${id}`;
  }

  async failStale(): Promise<number> {
    const res = await this.#db`
      UPDATE automation_runs SET status = 'failed', error = 'Stopped (server restart)', finished_at = now() WHERE status = 'running'`;
    return res.count;
  }

  async prune(automationId: Id, keep = 500): Promise<void> {
    await this.#db`
      DELETE FROM automation_runs WHERE automation_id = ${automationId} AND id NOT IN (
        SELECT id FROM automation_runs WHERE automation_id = ${automationId} ORDER BY started_at DESC LIMIT ${keep})`;
  }
}
