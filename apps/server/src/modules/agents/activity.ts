import { diffLines } from 'diff';
import {
  renderServerMessage,
  sm,
  type AgentActivityRow,
  type AgentActivityStatus,
  type AgentActivityVerb,
  type AgentGuardKind,
  type AgentRunEvent,
  type Id,
  type IsoDate,
  type ServerMessage,
} from '@hive/contracts';

/**
 * PLAN §15.1 p.13: readable agent activity. Run events (tool calls, results, approvals, errors,
 * guard interventions) are mapped to rows "action · object · outcome":
 *
 *   Edited  src/pay.ts            +12 −3
 *   Ran tests  npm test           2 errors
 *   Read  src/a.ts               (consecutive reads / searches are folded by the UI)
 *
 * A row is identified by the tool_use id (or `<runId>:<seq>`), so the live view updates it in place
 * when the result arrives. The mapping is deterministic: replaying the persisted events yields the
 * same rows (GET /runs/:id/activity), live events go out as `agent.activity.row`.
 */

/** Guard hook intervention (PLAN p.4): emitted by the provider plugin / run manager. */
export interface GuardRunEvent {
  type: 'guard';
  guard: AgentGuardKind;
  message: string;
  /** objection number within the prompt (todo / reply guards) */
  count?: number;
}

export type ActivityEvent = AgentRunEvent | GuardRunEvent;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const s = (v: unknown): string => (typeof v === 'string' ? v : '');
const camel = (key: string): string => key.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
/** field of a tool input; persisted events come back from the database with camelCased keys */
const f = (rec: Rec, key: string): unknown => (key in rec ? rec[key] : rec[camel(key)]);

// ---- plurals (one / few / many) ----------------------------------------------------------------------

/** Three plural forms (one, few, many) with the Polish rule: 1 plik · 2 pliki · 5 plików. English passes the same word as few and many. */
export function plural(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count);
  if (abs === 1) return one;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

export const countOf = (count: number, one: string, few: string, many: string): string => `${count} ${plural(count, one, few, many)}`;

// ---- helpers -----------------------------------------------------------------------------------

/** `mcp__hive__post_message` → { server: 'hive', name: 'post_message' } */
export function splitTool(name: string): { server: string | null; name: string } {
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? { server: m[1]!, name: m[2]! } : { server: null, name };
}

function shortPath(path: string, cwd: string | null): string {
  let p = path;
  if (cwd && (p === cwd || p.startsWith(cwd.endsWith('/') ? cwd : `${cwd}/`))) p = p.slice(cwd.length).replace(/^\/+/, '') || '.';
  return p.length > 120 ? `…${p.slice(-119)}` : p;
}

function clip(text: string, max = 120): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function outputText(output: unknown): string {
  if (typeof output === 'string') return output;
  if (output === null || output === undefined) return '';
  try {
    return JSON.stringify(output);
  } catch {
    return String(output);
  }
}

/** lines added / removed between two texts */
export function lineDiff(before: string, after: string): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const part of diffLines(before, after)) {
    const lines = part.count ?? part.value.split('\n').filter((l, i, a) => l !== '' || i < a.length - 1).length;
    if (part.added) added += lines;
    else if (part.removed) removed += lines;
  }
  return { added, removed };
}

const countLines = (text: string): number => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);

const TEST_COMMAND =
  /\b(?:(?:npm|pnpm|yarn|bun)\s+(?:run\s+)?test|npx\s+vitest|vitest|jest|pytest|py\.test|cargo\s+(?:test|nextest)|go\s+test|mix\s+test|rspec|phpunit|node\s+--test|deno\s+test|dotnet\s+test|gradle\w*\s+test|mvn\w*\s+test|make\s+test|tox)\b/;

export function isTestCommand(command: string): boolean {
  return TEST_COMMAND.test(command);
}

/** failed / passed counts from common test runner summaries (vitest, jest, pytest, cargo, go) */
export function testCounts(output: string): { failed: number | null; passed: number | null } {
  const last = (re: RegExp): number | null => {
    let found: number | null = null;
    for (const m of output.matchAll(re)) found = Number(m[1]);
    return found;
  };
  const failed = last(/(\d+)\s+(?:failed|failing|failures?)\b/gi);
  const passed = last(/(\d+)\s+(?:passed|passing)\b/gi);
  return { failed, passed };
}

const GUARD_LABELS: Record<AgentGuardKind, ServerMessage> = {
  todo_continuation: sm('activity.guard.todo_continuation'),
  reply_guard: sm('activity.guard.reply_guard'),
  compact_reinject: sm('activity.guard.compact_reinject'),
};

/**
 * PLQ-490 (D42): words the server writes into a row (not a path, command or agent text) go out as
 * a message key next to the English text, so every reader sees them in their language.
 */
const said = (m: ServerMessage): { text: string; i18n: ServerMessage } => ({ text: renderServerMessage('en', m), i18n: m });
const outcomeOf = (m: ServerMessage): Pick<AgentActivityRow, 'outcome' | 'outcomeI18n'> => ({ outcome: renderServerMessage('en', m), outcomeI18n: m });

/** Set the outcome of a row: text the server did not write (tool output) drops an earlier key. */
function setOutcome(row: AgentActivityRow, outcome: string | ServerMessage): void {
  if (typeof outcome === 'string') {
    row.outcome = outcome;
    delete row.outcomeI18n;
  } else Object.assign(row, outcomeOf(outcome));
}

// ---- the tracker -------------------------------------------------------------------------------

interface Pending {
  row: AgentActivityRow;
  tool: string;
  input: Rec;
}

export class ActivityTracker {
  readonly #runId: Id;
  #cwd: string | null;
  readonly #rows = new Map<string, AgentActivityRow>();
  readonly #order: string[] = [];
  readonly #pending = new Map<string, Pending>();
  readonly #approvals = new Map<string, string>();
  readonly #touched = new Set<string>();
  #lastMessage: string | null = null;

  constructor(runId: Id, opts: { cwd?: string | null } = {}) {
    this.#runId = runId;
    this.#cwd = opts.cwd ?? null;
  }

  /** the run's workspace (paths are shown relative to it) */
  setCwd(cwd: string | null): void {
    this.#cwd = cwd;
  }

  rows(): AgentActivityRow[] {
    return this.#order.map((id) => this.#rows.get(id)!);
  }

  #put(row: AgentActivityRow): AgentActivityRow {
    if (!this.#rows.has(row.id)) this.#order.push(row.id);
    this.#rows.set(row.id, row);
    return row;
  }

  #row(seq: number, at: IsoDate, verb: AgentActivityVerb, object: string | null, extra: Partial<AgentActivityRow> = {}): AgentActivityRow {
    return {
      id: `${this.#runId}:${seq}`,
      runId: this.#runId,
      verb,
      object,
      outcome: null,
      status: 'ok',
      collapsedKind: null,
      rawRef: { fromSeq: seq, toSeq: seq },
      startedAt: at,
      finishedAt: at,
      ...extra,
    };
  }

  /** Feed one event; returns the rows it created or changed (to broadcast). */
  push(seq: number, event: ActivityEvent, at: IsoDate = new Date().toISOString()): AgentActivityRow[] {
    switch (event.type) {
      case 'tool_use':
        return [this.#toolUse(seq, event, at)];
      case 'tool_result':
        return this.#toolResult(seq, event, at);
      case 'approval_request': {
        // the request is about the tool call waiting for it (the latest one still running): the
        // row goes right before that tool's row, so the run reads "asked → ran"
        const tool = [...this.#pending.values()].at(-1)?.row ?? null;
        const row = this.#row(seq, at, 'asked', clip(approvalObject(event.title), 160), {
          status: 'blocked',
          finishedAt: null,
          rawRef: { fromSeq: seq, toSeq: null },
          ...(tool ? { detail: { forRowId: tool.id } } : {}),
        });
        this.#rows.set(row.id, row);
        const at_ = tool ? this.#order.indexOf(tool.id) : -1;
        if (!this.#order.includes(row.id)) {
          if (at_ >= 0) this.#order.splice(at_, 0, row.id);
          else this.#order.push(row.id);
        }
        this.#approvals.set(event.requestId, row.id);
        return [row];
      }
      case 'approval_auto': {
        // PLQ-428: allowed by a permission rule: a settled row right before the tool it is about
        const tool = [...this.#pending.values()].at(-1)?.row ?? null;
        // PLQ-430: or by the run's autonomy level ("Decided automatically: autonomy level Auto")
        const via = event.via === 'autonomy' && event.level ? { autonomy: event.level } : event.ruleId ? { ruleId: event.ruleId } : {};
        const object = event.via === 'autonomy' && event.source ? `${event.rule} (${event.source})` : event.rule;
        const row = this.#row(seq, at, 'allowed', clip(object, 160), {
          detail: { ...(tool ? { forRowId: tool.id } : {}), ...via },
        });
        this.#rows.set(row.id, row);
        const at_ = tool ? this.#order.indexOf(tool.id) : -1;
        if (!this.#order.includes(row.id)) {
          if (at_ >= 0) this.#order.splice(at_, 0, row.id);
          else this.#order.push(row.id);
        }
        return [row];
      }
      case 'status': {
        if (event.status !== 'running' || this.#approvals.size === 0) return [];
        // the run continues: pending approvals were decided
        return this.#settleApprovals(seq, at);
      }
      case 'error': {
        const row = this.#put(this.#row(seq, at, 'failed', null, { outcome: clip(event.message, 240), status: 'error' }));
        return [row];
      }
      case 'message': {
        if (!event.text.trim()) return [];
        const row = this.#put(this.#row(seq, at, 'thought', null, { outcome: clip(event.text, 160) }));
        this.#lastMessage = row.id;
        return [row];
      }
      case 'guard': {
        const row = this.#put(
          this.#row(seq, at, 'guarded', GUARD_LABELS[event.guard] ? renderServerMessage('en', GUARD_LABELS[event.guard]) : event.guard, {
            ...(GUARD_LABELS[event.guard] ? { objectI18n: GUARD_LABELS[event.guard] } : {}),
            outcome: clip(event.message, 200),
            status: event.guard === 'compact_reinject' ? 'ok' : 'error',
          }),
        );
        return [row];
      }
      case 'done': {
        const changed: AgentActivityRow[] = [...this.#settleApprovals(seq, at)];
        for (const p of this.#pending.values()) {
          const row: AgentActivityRow = {
            ...p.row,
            status: (event.status === 'succeeded' ? 'ok' : 'error') as AgentActivityStatus,
            finishedAt: at,
            ...(p.row.outcome === null && event.status !== 'succeeded' ? outcomeOf(sm('activity.outcome.stopped')) : {}),
          };
          changed.push(this.#put(row));
        }
        this.#pending.clear();
        // the last assistant message of a successful run is the reply
        if (this.#lastMessage && event.status === 'succeeded') {
          const last = this.#rows.get(this.#lastMessage);
          if (last && last.verb === 'thought') changed.push(this.#put({ ...last, verb: 'replied' }));
        }
        return changed;
      }
      default:
        return [];
    }
  }

  #settleApprovals(seq: number, at: IsoDate): AgentActivityRow[] {
    const out: AgentActivityRow[] = [];
    for (const id of this.#approvals.values()) {
      const row = this.#rows.get(id);
      if (row && row.status === 'blocked') out.push(this.#put({ ...row, status: 'ok', finishedAt: at, rawRef: { ...row.rawRef, toSeq: seq } }));
    }
    this.#approvals.clear();
    return out;
  }

  #toolUse(seq: number, ev: Extract<AgentRunEvent, { type: 'tool_use' }>, at: IsoDate): AgentActivityRow {
    const input = isRec(ev.input) ? ev.input : {};
    const { server, name } = splitTool(ev.name);
    const path = s(f(input, 'file_path')) || s(f(input, 'notebook_path')) || s(f(input, 'path'));
    // F7: a run continued after a pause (or a resumed session) may reuse a tool id; a step that is
    // already done keeps its row, the new call gets its own (steps before and after the pause both count)
    const id = this.#rows.has(ev.id) && !this.#pending.has(ev.id) ? `${ev.id}~${seq}` : ev.id;
    const base = { id, status: 'running' as AgentActivityStatus, finishedAt: null, rawRef: { fromSeq: seq, toSeq: null, toolUseId: ev.id } };
    let verb: AgentActivityVerb = 'called';
    let object: string | null = server ? `${server}: ${name}` : name;
    let objectI18n: ServerMessage | undefined;
    let collapsedKind: AgentActivityRow['collapsedKind'] = null;
    let outcome: string | null = null;
    let outcomeI18n: ServerMessage | undefined;
    let detail: AgentActivityRow['detail'];
    /** an object the server words (PLQ-490) */
    const named = (m: ServerMessage): string => {
      const { text, i18n } = said(m);
      objectI18n = i18n;
      return text;
    };
    /** an outcome the server words */
    const told = (m: ServerMessage): string => {
      const { text, i18n } = said(m);
      outcomeI18n = i18n;
      return text;
    };

    if (!server) {
      switch (name) {
        case 'Read':
        case 'NotebookRead':
          verb = 'read';
          object = path ? shortPath(path, this.#cwd) : named(sm('activity.object.file'));
          collapsedKind = 'read';
          break;
        case 'LS':
          verb = 'read';
          object = path ? `${shortPath(path, this.#cwd)}/` : named(sm('activity.object.directory'));
          collapsedKind = 'read';
          break;
        case 'Glob':
        case 'Grep':
          verb = 'searched';
          object = clip(s(f(input, 'pattern')) || s(f(input, 'query')) || name, 100);
          collapsedKind = 'search';
          break;
        case 'Edit':
        case 'MultiEdit':
        case 'NotebookEdit': {
          verb = 'edited';
          object = path ? shortPath(path, this.#cwd) : named(sm('activity.object.file'));
          const edits = name === 'MultiEdit' && Array.isArray(f(input, 'edits')) ? (f(input, 'edits') as unknown[]).filter(isRec) : [input];
          let added = 0;
          let removed = 0;
          for (const e of edits) {
            const d = lineDiff(s(f(e, 'old_string')), s(f(e, 'new_string') ?? f(e, 'new_source')));
            added += d.added;
            removed += d.removed;
          }
          detail = { added, removed };
          outcome = `+${added} −${removed}`;
          break;
        }
        case 'Write': {
          const lines = countLines(s(f(input, 'content')));
          verb = path && this.#touched.has(path) ? 'edited' : 'created';
          object = path ? shortPath(path, this.#cwd) : named(sm('activity.object.file'));
          detail = { added: lines };
          outcome = `+${lines}`;
          break;
        }
        case 'Bash': {
          const command = s(f(input, 'command'));
          verb = isTestCommand(command) ? 'tested' : 'ran';
          object = clip(command, 140) || named(sm('activity.object.command'));
          break;
        }
        case 'WebFetch':
          verb = 'fetched';
          object = clip(s(f(input, 'url')), 140);
          break;
        case 'WebSearch':
          verb = 'searched';
          object = clip(s(f(input, 'query')), 100);
          collapsedKind = 'search';
          break;
        case 'Task':
        case 'Agent':
          verb = 'delegated';
          object = clip(s(f(input, 'description')) || s(f(input, 'subagent_type')), 100) || named(sm('activity.object.subagent'));
          break;
        case 'TodoWrite': {
          const todos = Array.isArray(f(input, 'todos')) ? (f(input, 'todos') as unknown[]).filter(isRec) : [];
          const done = todos.filter((t) => f(t, 'status') === 'completed').length;
          object = named(sm('activity.object.taskList'));
          outcome = told(sm('activity.outcome.todos', { done, total: todos.length }));
          detail = { count: todos.length, passed: done };
          break;
        }
        case 'TaskCreate':
        case 'TaskUpdate':
          object = named(sm('activity.object.taskListItem', { item: clip(s(f(input, 'subject')) || s(input['taskId']) || s(f(input, 'status')), 80) }));
          break;
        case 'Skill':
          object = named(sm('activity.object.skill', { name: clip(s(f(input, 'skill')) || s(f(input, 'command')), 80) }));
          break;
      }
    } else if (server === 'hive') {
      switch (name) {
        case 'post_message':
          verb = 'replied';
          object = named(sm('activity.object.teamChat'));
          outcome = clip(s(f(input, 'body')), 100);
          break;
        case 'search_knowledge':
          verb = 'searched';
          object = named(sm('activity.object.knowledgeQuery', { text: clip(s(f(input, 'query')), 80) }));
          collapsedKind = 'search';
          break;
        case 'search_code':
          verb = 'searched';
          object = named(sm('activity.object.codeQuery', { text: clip(s(f(input, 'query')), 80) }));
          collapsedKind = 'search';
          break;
        case 'read_code':
          verb = 'read';
          object = named(sm('activity.object.codeFile', { path: clip(s(f(input, 'path')), 80) }));
          collapsedKind = 'read';
          break;
        case 'read_knowledge':
          verb = 'read';
          object = named(sm('activity.object.knowledgeDocument'));
          collapsedKind = 'read';
          break;
        case 'write_knowledge':
          verb = s(f(input, 'id')) ? 'edited' : 'created';
          object = named(sm('activity.object.knowledgeTitle', { title: clip(s(f(input, 'title')), 80) }));
          break;
        case 'create_task':
          verb = 'created';
          object = named(sm('activity.object.taskTitle', { title: clip(s(f(input, 'title')), 80) }));
          break;
        case 'update_task':
          verb = 'edited';
          object = named(sm('activity.object.task'));
          break;
        case 'get_task':
          verb = 'read';
          object = named(sm('activity.object.task'));
          collapsedKind = 'read';
          break;
        case 'remember':
          object = named(sm('activity.object.memory'));
          outcome = clip(s(f(input, 'content')), 80);
          break;
        case 'recall':
          verb = 'read';
          object = named(sm('activity.object.memory'));
          collapsedKind = 'read';
          break;
        case 'ask_choices':
        case 'request_decision':
          verb = 'asked';
          object = clip(s(f(input, 'question')), 120);
          break;
        case 'request_approval':
          verb = 'asked';
          object = clip(s(f(input, 'title')), 120);
          break;
        case 'canvas_get':
          verb = 'read';
          object = named(sm('activity.object.channelDocument'));
          collapsedKind = 'read';
          break;
        case 'canvas_set':
          verb = 'edited';
          object = named(sm('activity.object.channelDocument'));
          break;
        case 'delegate_to_remote_agent':
          verb = 'delegated';
          object = clip(s(f(input, 'agent')) || s(input['agentId']), 80) || named(sm('activity.object.remoteAgent'));
          break;
        case 'list_remote_agents':
          verb = 'read';
          object = named(sm('activity.object.remoteAgents'));
          collapsedKind = 'read';
          break;
      }
    }
    if (path) this.#touched.add(path);
    const row: AgentActivityRow = {
      runId: this.#runId,
      verb,
      object,
      outcome,
      ...(objectI18n ? { objectI18n } : {}),
      ...(outcomeI18n ? { outcomeI18n } : {}),
      collapsedKind,
      startedAt: at,
      ...base,
      ...(detail ? { detail } : {}),
    };
    this.#pending.set(ev.id, { row, tool: ev.name, input });
    return this.#put(row);
  }

  #toolResult(seq: number, ev: Extract<AgentRunEvent, { type: 'tool_result' }>, at: IsoDate): AgentActivityRow[] {
    const p = this.#pending.get(ev.id);
    if (!p) return [];
    this.#pending.delete(ev.id);
    const out = outputText(ev.output);
    const { server, name } = splitTool(p.tool);
    const row: AgentActivityRow = { ...p.row, status: ev.isError ? 'error' : 'ok', finishedAt: at, rawRef: { ...p.row.rawRef, toSeq: seq } };
    // failed reads / searches are never folded away
    if (ev.isError) row.collapsedKind = null;

    if (!server && (name === 'Glob' || name === 'Grep' || name === 'WebSearch')) {
      if (ev.isError) setOutcome(row, clip(out, 160) || sm('activity.outcome.error'));
      else {
        const found = /Found (\d+)/i.exec(out);
        const count = found ? Number(found[1]) : /^No (?:files|matches) found/i.test(out.trim()) ? 0 : out.split('\n').filter((l) => l.trim()).length;
        setOutcome(row, sm('activity.outcome.results', { count }));
        row.detail = { ...row.detail, count };
      }
    } else if (!server && name === 'Bash') {
      const exit = /exit code[:\s]+(\d+)/i.exec(out);
      const exitCode = exit ? Number(exit[1]) : ev.isError ? 1 : 0;
      if (row.verb === 'tested') {
        const { failed, passed } = testCounts(out);
        const failedN = failed ?? (ev.isError ? null : 0);
        row.detail = { ...row.detail, exitCode, ...(failed !== null ? { failed } : {}), ...(passed !== null ? { passed } : {}) };
        if (failedN && failedN > 0) {
          row.status = 'error';
          setOutcome(row, sm('activity.outcome.errors', { count: failedN }));
        } else if (ev.isError) setOutcome(row, exitCode ? sm('activity.outcome.testsFailedCode', { code: exitCode }) : sm('activity.outcome.testsFailed'));
        else setOutcome(row, passed !== null ? sm('activity.outcome.allPassed', { count: passed }) : sm('activity.outcome.passed'));
      } else {
        row.detail = { ...row.detail, exitCode };
        Object.assign(
          row,
          outcomeOf(
            ev.isError
              ? exitCode
                ? sm('activity.outcome.errorCode', { code: exitCode })
                : sm('activity.outcome.error')
              : exitCode
                ? sm('activity.outcome.code', { code: exitCode })
                : sm('activity.outcome.ok'),
          ),
        );
      }
    } else if (ev.isError) {
      setOutcome(row, clip(out, 160) || sm('activity.outcome.error'));
    }
    return [this.#put(row)];
  }
}

/**
 * Object of a permission row: "Run command: echo smoke" → 'run command "echo smoke"'
 * (shown after the "asked for permission" verb).
 */
export function approvalObject(title: string): string {
  const t = title.trim();
  const lc = (x: string) => (x.length > 1 && x[1] === x[1]!.toLowerCase() ? x[0]!.toLowerCase() + x.slice(1) : x);
  const m = /^([^:\n]{1,80}):\s*([\s\S]+)$/.exec(t);
  if (!m) return lc(t);
  const what = m[2]!.trim().replace(/^[„"]|[”"]$/g, '');
  return `${lc(m[1]!.trim())} "${what}"`;
}

/** Rows of a whole run from its persisted events. */
export function activityFromEvents(runId: Id, events: readonly { seq: number; data: ActivityEvent; createdAt?: IsoDate }[], opts: { cwd?: string | null } = {}): AgentActivityRow[] {
  const t = new ActivityTracker(runId, opts);
  for (const e of events) t.push(e.seq, e.data, e.createdAt ?? new Date(0).toISOString());
  return t.rows();
}
