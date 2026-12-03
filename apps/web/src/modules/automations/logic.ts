import { jsonObjectSchema, type Json, type JsonObject } from '@hive/contracts';
import { formatDate, formatDateParts, formatNumber, formatRelative, lazyRecord } from '@/shell';
import { automationsMessages } from './messages';
import type {
  ActionKind,
  AutomationActionDef,
  AutomationDef,
  AutomationInput,
  AutomationOptions,
  AutomationTriggerDef,
  CatchUpPolicy,
  DeliveryMode,
  RunStatus,
  SchedulePreset,
  TriggerKind,
} from './types';

// ---------------------------------------------------------------------------------------------
// Labels
// ---------------------------------------------------------------------------------------------

const { t } = automationsMessages;

export const TRIGGER_LABEL: Readonly<Record<TriggerKind, string>> = lazyRecord(['schedule', 'webhook', 'poll', 'event'], (k) => t(`triggerKind.${k}`));

const CATCH_UP = ['once', 'all', 'skip'] as const satisfies readonly CatchUpPolicy[];
export const CATCH_UP_OPTIONS: readonly { readonly value: CatchUpPolicy; readonly label: string; readonly help: string }[] = CATCH_UP.map((value) => ({
  value,
  get label() {
    return t(`catchUp.${value}`);
  },
  get help() {
    return t(`catchUp.${value}.help`);
  },
}));

export const DELIVERY_LABEL: Readonly<Record<DeliveryMode, string>> = lazyRecord(['webhook', 'polling', 'webhook+polling', 'none'], (k) => t(`delivery.${k}`));

/** "every 5 min" for poll intervals given in seconds. */
export function describeIntervalSeconds(seconds: number): string {
  return seconds % 60 === 0 ? describeInterval(seconds / 60) : t('interval.seconds', { count: seconds });
}
export const ACTION_LABEL: Readonly<Record<ActionKind, string>> = lazyRecord(['run_agent', 'run_workflow', 'create_task', 'post_message'], (k) => t(`action.${k}`));
const RUN_TONE = { running: 'info', succeeded: 'success', failed: 'danger', no_changes: 'neutral', waiting: 'info', blocked: 'warning' } as const;
export const RUN_STATUS: Readonly<Record<RunStatus, { readonly label: string; readonly tone: 'info' | 'success' | 'danger' | 'neutral' | 'warning' }>> = {
  running: {
    get label() {
      return t('runStatus.running');
    },
    tone: RUN_TONE.running,
  },
  succeeded: {
    get label() {
      return t('runStatus.succeeded');
    },
    tone: RUN_TONE.succeeded,
  },
  failed: {
    get label() {
      return t('runStatus.failed');
    },
    tone: RUN_TONE.failed,
  },
  no_changes: {
    get label() {
      return t('runStatus.no_changes');
    },
    tone: RUN_TONE.no_changes,
  },
  // PLQ-574 (D60, a1): an automatic start waits for, or has no, device of the owner
  waiting: {
    get label() {
      return t('runStatus.waiting');
    },
    tone: RUN_TONE.waiting,
  },
  blocked: {
    get label() {
      return t('runStatus.blocked');
    },
    tone: RUN_TONE.blocked,
  },
};
export const RUN_TRIGGER_LABEL = lazyRecord(['schedule', 'webhook', 'event', 'manual', 'poll'], (k) => t(`runTrigger.${k}`));
export const PRIORITY_LABEL = lazyRecord(['none', 'low', 'medium', 'high', 'urgent'], (k) => t(`priority.${k}`));

export function describeInterval(minutes: number): string {
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return d === 1 ? t('interval.daily') : t('interval.days', { count: d });
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return h === 1 ? t('interval.hourly') : t('interval.hours', { count: h });
  }
  return minutes === 1 ? t('interval.everyMinute') : t('interval.minutes', { count: minutes });
}

/** Human description of a cron pattern for the simple cases, else the raw pattern. */
export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `cron: ${cron}`;
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const fixedTime = /^\d+$/.test(min) && /^\d+$/.test(hour);
  const time = fixedTime ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}` : '';
  if (fixedTime && dom === '*' && month === '*') {
    if (dow === '*') return t('cron.daily', { time });
    if (dow === '1-5') return t('cron.weekdays', { time });
    if (/^[0-6]$/.test(dow)) return t(`cron.weekday.${dow as '0' | '1' | '2' | '3' | '4' | '5' | '6'}`, { time });
  }
  const every = /^\*\/(\d+)$/.exec(min);
  if (every && hour === '*' && dom === '*' && month === '*' && dow === '*') return describeInterval(Number(every[1]));
  if (min === '0' && hour === '*' && dom === '*' && month === '*' && dow === '*') return t('interval.hourly');
  return `cron: ${cron}`;
}

export function describeTrigger(trigger: AutomationTriggerDef, options?: Pick<AutomationOptions, 'apps' | 'events'> | null): string {
  switch (trigger.kind) {
    case 'schedule': {
      const p = trigger.preset;
      if (p?.type === 'daily') return capitalize(t('cron.daily', { time: p.time }));
      if (p?.type === 'weekdays') return capitalize(t('cron.weekdays', { time: p.time }));
      if (p?.type === 'interval') return capitalize(describeInterval(p.minutes));
      return capitalize(describeCron(trigger.cron));
    }
    case 'webhook': {
      const app = options?.apps.find((a) => a.slug === trigger.source);
      const label = app?.events.find((e) => e.event === trigger.event)?.label ?? trigger.event;
      return `${app?.name ?? capitalize(trigger.source)}: ${label}`;
    }
    case 'event': {
      const label = options?.events.find((e) => e.event === trigger.event)?.label ?? trigger.event;
      return label;
    }
    case 'poll': {
      const app = options?.apps.find((a) => a.slug === trigger.source);
      const label = app?.events.find((e) => e.event === trigger.event)?.label ?? trigger.event;
      return t('pollTrigger', { app: app?.name ?? capitalize(trigger.source), event: label, interval: describeIntervalSeconds(trigger.intervalSeconds) });
    }
  }
}

export function capitalize(s: string): string {
  return s ? s[0]!.toUpperCase() + s.slice(1) : s;
}

export function describeAction(
  action: AutomationActionDef,
  lookup: {
    agent?: (id: string) => string | undefined;
    workflow?: (id: string) => string | undefined;
    channel?: (id: string) => string | undefined;
    project?: (id: string) => string | undefined;
  } = {},
): string {
  switch (action.kind) {
    case 'run_agent':
      return (
        t('describe.agent', { name: lookup.agent?.(action.agentId) ?? action.agentSlug ?? t('describe.unknown') }) +
        (action.postToChannelId ? ` → #${lookup.channel?.(action.postToChannelId) ?? t('describe.channel')}` : '')
      );
    case 'run_workflow':
      return t('describe.workflow', { name: lookup.workflow?.(action.workflowId) ?? action.workflowSlug ?? t('describe.unknown') });
    case 'create_task':
      return action.projectId && !action.projectId.includes('{{')
        ? t('describe.taskIn', { title: action.title, project: lookup.project?.(action.projectId) ?? t('describe.project') })
        : t('describe.task', { title: action.title });
    case 'post_message':
      return t('describe.message', { channel: lookup.channel?.(action.channelId) ?? t('describe.channel') });
  }
}

// ---------------------------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------------------------

export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return '–';
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return diff < 0 ? t('time.justNow') : t('time.inAMoment');
  if (abs < 3600) return formatRelative(Math.round(diff / 60), 'minute');
  if (abs < 86400) return formatRelative(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return formatRelative(Math.round(diff / 86400), 'day');
  return formatDate(iso);
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '–';
  return formatDateParts(iso, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function duration(start: string, end: string | null): string {
  if (!end) return '';
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${formatNumber(ms / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

// ---------------------------------------------------------------------------------------------
// Filters (editor rows ↔ JSON filter)
// ---------------------------------------------------------------------------------------------

const FILTER_OP_IDS = ['eq', 'ne', 'in', 'contains', 'regex', 'gt', 'lt', 'exists'] as const;
export const FILTER_OPS: readonly { readonly op: (typeof FILTER_OP_IDS)[number]; readonly label: string }[] = FILTER_OP_IDS.map((op) => ({
  op,
  get label() {
    return t(`filterOp.${op}`);
  },
}));
export type FilterOp = (typeof FILTER_OP_IDS)[number];

export interface FilterRow {
  path: string;
  op: FilterOp;
  value: string;
}

function scalar(value: string): Json {
  const v = value.trim();
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v !== '' && !Number.isNaN(Number(v)) && /^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  return v;
}

export function rowsToFilter(rows: FilterRow[]): JsonObject | undefined {
  const out: JsonObject = {};
  for (const r of rows) {
    const path = r.path.trim();
    if (!path) continue;
    let cond: Json;
    switch (r.op) {
      case 'eq':
        cond = scalar(r.value);
        break;
      case 'ne':
        cond = { $ne: scalar(r.value) };
        break;
      case 'in':
        cond = r.value
          .split(',')
          .map((v) => scalar(v))
          .filter((v) => v !== '');
        break;
      case 'contains':
        cond = { $contains: r.value };
        break;
      case 'regex':
        cond = { $regex: r.value };
        break;
      case 'gt':
        cond = { $gt: Number(r.value) };
        break;
      case 'lt':
        cond = { $lt: Number(r.value) };
        break;
      case 'exists':
        cond = { $exists: true };
        break;
    }
    const prev = out[path];
    // two conditions on one path: merge operator objects
    if (prev && typeof prev === 'object' && !Array.isArray(prev) && cond && typeof cond === 'object' && !Array.isArray(cond)) out[path] = { ...prev, ...cond };
    else out[path] = cond;
  }
  return Object.keys(out).length ? out : undefined;
}

const OP_BY_KEY: Record<string, FilterOp> = { $ne: 'ne', $contains: 'contains', $regex: 'regex', $gt: 'gt', $gte: 'gt', $lt: 'lt', $lte: 'lt', $exists: 'exists', $eq: 'eq', $in: 'in' };

/** JSON filter → rows; null when it uses constructs the row editor can't show ($or, nested objects). */
export function filterToRows(filter: JsonObject | undefined): FilterRow[] | null {
  if (!filter) return [];
  const rows: FilterRow[] = [];
  for (const [path, cond] of Object.entries(filter)) {
    if (path.startsWith('$')) return null;
    if (Array.isArray(cond)) rows.push({ path, op: 'in', value: cond.map(String).join(', ') });
    else if (cond !== null && typeof cond === 'object') {
      for (const [k, v] of Object.entries(cond)) {
        const op = OP_BY_KEY[k];
        if (!op) return null;
        rows.push({ path, op, value: op === 'exists' ? '' : Array.isArray(v) ? v.map(String).join(', ') : String(v) });
      }
    } else rows.push({ path, op: 'eq', value: cond === null ? '' : String(cond) });
  }
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Editor draft
// ---------------------------------------------------------------------------------------------

export interface Draft {
  name: string;
  description: string;
  projectId: string;
  enabled: boolean;
  ownerId: string;
  triggerKind: TriggerKind;
  schedule: { preset: SchedulePreset['type']; time: string; minutes: number; cron: string; timezone: string; catchUp: CatchUpPolicy };
  /** integration + event of webhook and poll triggers */
  webhook: { source: string; event: string };
  poll: { intervalMinutes: number };
  event: { event: string };
  filters: FilterRow[];
  /** raw JSON filter (advanced mode / unsupported constructs) */
  filterJson: string | null;
  dedupeKey: string;
  actions: AutomationActionDef[];
  /** PLQ-574 (D60, b2): "Where to run" for automatic starts (null = any online device of the owner; absent = not loaded / unchanged) */
  runWhere?: string | null;
}

export const DEFAULT_TIMEZONE = 'Europe/Warsaw';

export function emptyDraft(ownerId: string): Draft {
  return {
    name: '',
    description: '',
    projectId: '',
    enabled: true,
    ownerId,
    triggerKind: 'schedule',
    schedule: { preset: 'weekdays', time: '09:00', minutes: 60, cron: '0 9 * * 1-5', timezone: DEFAULT_TIMEZONE, catchUp: 'once' },
    webhook: { source: 'github', event: 'pull_request.opened' },
    poll: { intervalMinutes: 5 },
    event: { event: 'task.created' },
    filters: [],
    filterJson: null,
    dedupeKey: '',
    actions: [],
  };
}

export function emptyAction(kind: ActionKind): AutomationActionDef {
  switch (kind) {
    case 'run_agent':
      return { kind, agentId: '', instruction: '', postToChannelId: '' };
    case 'run_workflow':
      return { kind, workflowId: '' };
    case 'create_task':
      return { kind, projectId: '', title: '', description: '', priority: 'none', labels: [] };
    case 'post_message':
      return { kind, channelId: '', body: '' };
  }
}

export function draftFromAutomation(a: AutomationDef): Draft {
  const d = emptyDraft(a.ownerId);
  d.name = a.name;
  d.description = a.description;
  d.projectId = a.projectId ?? '';
  d.enabled = a.enabled;
  d.dedupeKey = a.dedupeKey;
  d.actions = a.actions.map((x) => ({ ...x }));
  d.runWhere = a.runWhere ?? null;
  d.triggerKind = a.trigger.kind;
  const t = a.trigger;
  if (t.kind === 'schedule') {
    const p = t.preset ?? { type: 'cron' as const };
    d.schedule = {
      preset: p.type,
      time: p.type === 'daily' || p.type === 'weekdays' ? p.time : '09:00',
      minutes: p.type === 'interval' ? p.minutes : 60,
      cron: t.cron,
      timezone: t.timezone ?? DEFAULT_TIMEZONE,
      catchUp: t.catchUp ?? 'once',
    };
  } else {
    if (t.kind === 'webhook') d.webhook = { source: t.source, event: t.event };
    else if (t.kind === 'poll') {
      d.webhook = { source: t.source, event: t.event };
      d.poll = { intervalMinutes: Math.max(1, Math.round(t.intervalSeconds / 60)) };
    } else d.event = { event: t.event };
    const rows = filterToRows(t.filter);
    if (rows) d.filters = rows;
    else d.filterJson = JSON.stringify(t.filter, null, 2);
  }
  return d;
}

/** Why the advanced filter field cannot be used: not JSON, or JSON that is not an object. */
export type FilterJsonError = 'json' | 'object';

/** The advanced filter field: empty means no filter; otherwise it must be a JSON object. */
export function parseFilterJson(text: string): { ok: true; filter: JsonObject | undefined } | { ok: false; error: FilterJsonError } {
  const raw = text.trim();
  if (!raw) return { ok: true, filter: undefined };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, error: 'json' };
  }
  const parsed = jsonObjectSchema.safeParse(value);
  return parsed.success ? { ok: true, filter: parsed.data } : { ok: false, error: 'object' };
}

export function filterJsonMessage(error: FilterJsonError): string {
  return error === 'json' ? t('validate.filterJson') : t('validate.filterObject');
}

export function draftTrigger(d: Draft): AutomationTriggerDef {
  if (d.triggerKind === 'schedule') {
    const s = d.schedule;
    const preset: SchedulePreset =
      s.preset === 'daily'
        ? { type: 'daily', time: s.time }
        : s.preset === 'weekdays'
          ? { type: 'weekdays', time: s.time }
          : s.preset === 'interval'
            ? { type: 'interval', minutes: s.minutes }
            : { type: 'cron' };
    // the default policy is not stored, so existing automations keep an unchanged trigger
    return { kind: 'schedule', cron: s.preset === 'cron' ? s.cron.trim() : '', timezone: s.timezone || DEFAULT_TIMEZONE, preset, ...(s.catchUp !== 'once' ? { catchUp: s.catchUp } : {}) };
  }
  let filter: JsonObject | undefined;
  if (d.filterJson !== null) {
    const parsed = parseFilterJson(d.filterJson);
    // validateDraft reports this at the field and blocks saving; never save without the filter
    if (!parsed.ok) throw new Error(filterJsonMessage(parsed.error));
    filter = parsed.filter;
  } else filter = rowsToFilter(d.filters);
  if (d.triggerKind === 'webhook') return { kind: 'webhook', source: d.webhook.source, event: d.webhook.event.trim(), ...(filter ? { filter } : {}) };
  if (d.triggerKind === 'poll')
    return { kind: 'poll', source: d.webhook.source, event: d.webhook.event.trim(), intervalSeconds: Math.round(d.poll.intervalMinutes * 60), ...(filter ? { filter } : {}) };
  return { kind: 'event', event: d.event.event.trim(), ...(filter ? { filter } : {}) };
}

/** Strip empty optional fields so the server schema accepts the action. */
export function cleanAction(a: AutomationActionDef): AutomationActionDef {
  switch (a.kind) {
    case 'run_agent':
      return {
        ...(a.id ? { id: a.id } : {}),
        kind: a.kind,
        agentId: a.agentId,
        ...(a.agentSlug ? { agentSlug: a.agentSlug } : {}),
        instruction: a.instruction.trim(),
        ...(a.postToChannelId ? { postToChannelId: a.postToChannelId } : {}),
        ...(a.wait === false ? { wait: false } : {}),
        ...(a.noChangesMarker ? { noChangesMarker: a.noChangesMarker } : {}),
      };
    case 'run_workflow':
      return {
        ...(a.id ? { id: a.id } : {}),
        kind: a.kind,
        workflowId: a.workflowId,
        ...(a.workflowSlug ? { workflowSlug: a.workflowSlug } : {}),
        ...(a.taskId ? { taskId: a.taskId } : {}),
        ...(a.context && Object.keys(a.context).length ? { context: a.context } : {}),
      };
    case 'create_task':
      return {
        ...(a.id ? { id: a.id } : {}),
        kind: a.kind,
        projectId: a.projectId,
        title: a.title.trim(),
        ...(a.description ? { description: a.description } : {}),
        ...(a.priority && a.priority !== 'none' ? { priority: a.priority } : {}),
        ...(a.labels?.length ? { labels: a.labels } : {}),
        ...(a.startWorkflowId ? { startWorkflowId: a.startWorkflowId } : {}),
        ...(a.assignee ? { assignee: a.assignee } : {}),
        ...(a.dedupeKey ? { dedupeKey: a.dedupeKey } : {}),
      };
    case 'post_message':
      return { ...(a.id ? { id: a.id } : {}), kind: a.kind, channelId: a.channelId, body: a.body.trim() };
  }
}

export function draftToInput(d: Draft): AutomationInput {
  return {
    name: d.name.trim(),
    description: d.description.trim(),
    projectId: d.projectId || null,
    enabled: d.enabled,
    trigger: draftTrigger(d),
    actions: d.actions.map(cleanAction),
    ownerId: d.ownerId,
    dedupeKey: d.dedupeKey.trim(),
    ...(d.runWhere !== undefined ? { runWhere: d.runWhere } : {}),
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRef = (v: string | undefined) => !!v && (UUID_RE.test(v) || v.includes('{{'));

/** Client-side validation (messages keyed by field). The server validates again. */
export function validateDraft(d: Draft): Record<string, string> {
  const e: Record<string, string> = {};
  if (!d.name.trim()) e['name'] = t('validate.name');
  if (d.triggerKind === 'schedule') {
    if ((d.schedule.preset === 'daily' || d.schedule.preset === 'weekdays') && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.schedule.time)) e['schedule'] = t('validate.time');
    if (d.schedule.preset === 'interval' && (!Number.isInteger(d.schedule.minutes) || d.schedule.minutes < 1)) e['schedule'] = t('validate.interval');
    if (d.schedule.preset === 'cron' && d.schedule.cron.trim().split(/\s+/).length < 5) e['schedule'] = t('validate.cron');
  } else {
    if ((d.triggerKind === 'webhook' || d.triggerKind === 'poll') && (!d.webhook.source || !d.webhook.event.trim())) e['trigger'] = t('validate.integrationEvent');
    if (d.triggerKind === 'poll' && (!Number.isFinite(d.poll.intervalMinutes) || d.poll.intervalMinutes < 1 || d.poll.intervalMinutes > 7 * 24 * 60)) e['poll'] = t('validate.pollRange');
    if (d.triggerKind === 'event' && !d.event.event.trim()) e['trigger'] = t('validate.event');
    if (d.filterJson !== null) {
      const parsed = parseFilterJson(d.filterJson);
      if (!parsed.ok) e['filter'] = filterJsonMessage(parsed.error);
    }
  }
  if (d.actions.length === 0) e['actions'] = t('validate.actions');
  d.actions.forEach((a, i) => {
    const k = `action.${i}`;
    if (a.kind === 'run_agent') {
      if (!a.agentId && !a.agentSlug) e[k] = t('validate.agent');
      else if (!a.instruction.trim()) e[k] = t('validate.instruction');
    } else if (a.kind === 'run_workflow') {
      if (!a.workflowId && !a.workflowSlug) e[k] = t('validate.workflow');
    } else if (a.kind === 'create_task') {
      if (!a.title.trim()) e[k] = t('validate.taskTitle');
      else if (a.projectId && !isRef(a.projectId)) e[k] = t('validate.project');
      else if (!a.projectId && !d.projectId && d.triggerKind === 'schedule') e[k] = t('validate.taskProject');
    } else if (a.kind === 'post_message') {
      if (!isRef(a.channelId)) e[k] = t('validate.channel');
      else if (!a.body.trim()) e[k] = t('validate.messageBody');
    }
  });
  return e;
}

// ---------------------------------------------------------------------------------------------
// Quick-start templates (match the catalog automations)
// ---------------------------------------------------------------------------------------------

export const TEMPLATES = {
  digest: {
    get title() {
      return t('template.digest.title');
    },
    get description() {
      return t('template.digest.description');
    },
    apply(d: Draft): Draft {
      return {
        ...d,
        name: t('template.digest.name'),
        triggerKind: 'schedule',
        schedule: { ...d.schedule, preset: 'weekdays', time: '09:00' },
        actions: [{ kind: 'run_agent', agentId: '', instruction: t('template.digest.instruction'), postToChannelId: '' }],
      };
    },
  },
  sentry: {
    get title() {
      return t('template.sentry.title');
    },
    get description() {
      return t('template.sentry.description');
    },
    apply(d: Draft): Draft {
      return {
        ...d,
        name: t('template.sentry.name'),
        triggerKind: 'webhook',
        webhook: { source: 'sentry', event: 'issue.created' },
        filters: [{ path: 'issue.level', op: 'in', value: 'error, fatal' }],
        filterJson: null,
        dedupeKey: '{{issue.id}}',
        actions: [
          {
            kind: 'create_task',
            projectId: '',
            title: t('template.sentry.taskTitle', { title: '{{issue.title}}' }),
            description: t('template.sentry.taskDescription', { issue: '[{{issue.shortId}}]({{issue.url}})', level: '{{issue.level}}', count: '{{issue.count}}', culprit: '{{issue.culprit}}' }),
            priority: 'high',
            labels: ['bug', 'sentry'],
          },
          { kind: 'run_workflow', workflowId: '' },
        ],
      };
    },
  },
  review: {
    get title() {
      return t('template.review.title');
    },
    get description() {
      return t('template.review.description');
    },
    apply(d: Draft): Draft {
      return {
        ...d,
        name: t('template.review.title'),
        triggerKind: 'webhook',
        webhook: { source: 'github', event: 'pull_request.opened' },
        filters: [{ path: 'pr.draft', op: 'ne', value: 'true' }],
        filterJson: null,
        dedupeKey: '',
        actions: [
          {
            kind: 'run_agent',
            agentId: '',
            instruction: t('template.review.instruction', { number: '{{pr.number}}', title: '{{pr.title}}', repo: '{{repo}}', url: '{{pr.url}}' }),
            postToChannelId: '',
          },
        ],
      };
    },
  },
} as const;
export type TemplateId = keyof typeof TEMPLATES;

/** Variables available for the chosen trigger (for the hint chips). */
export function variablesFor(d: Pick<Draft, 'triggerKind' | 'webhook' | 'event'>, options: AutomationOptions | undefined): string[] {
  const common = options?.variables ?? ['automation.name', 'date', 'now'];
  let specific: string[] = [];
  if (d.triggerKind === 'webhook' || d.triggerKind === 'poll') specific = options?.apps.find((a) => a.slug === d.webhook.source)?.events.find((e) => e.event === d.webhook.event)?.variables ?? [];
  else if (d.triggerKind === 'event') specific = options?.events.find((e) => e.event === d.event.event)?.variables ?? [];
  else specific = ['payload.scheduledAt', 'catchUp.missed'];
  return [...new Set([...specific, ...common])];
}

/**
 * Automation → catalog `automation.json` for the org marketplace. Org-specific ids become
 * settings filled in after installing (`{{settings.projectId}}`, `{{settings.channelId}}`),
 * agents and workflows are referenced by slug.
 */
export function automationToCatalogFile(
  a: Pick<AutomationDef, 'trigger' | 'actions' | 'projectId'>,
  opts: Pick<AutomationOptions, 'agents' | 'workflows'>,
): { schemaVersion: 1; trigger: unknown; actions: unknown[]; settings: unknown[] } {
  const settings = new Map<string, { key: string; label: string; type: 'project' | 'channel'; required: boolean }>();
  const project = (v: string | undefined | null) => {
    if (!v || !UUID_RE.test(v)) return v ?? '';
    settings.set('projectId', { key: 'projectId', label: t('setting.project'), type: 'project', required: true });
    return '{{settings.projectId}}';
  };
  const channel = (v: string | undefined | null) => {
    if (!v || !UUID_RE.test(v)) return v ?? '';
    settings.set('channelId', { key: 'channelId', label: t('setting.channel'), type: 'channel', required: true });
    return '{{settings.channelId}}';
  };
  const agentSlug = (id: string, slug?: string) => {
    const s = slug || opts.agents?.find((x) => x.id === id)?.slug;
    if (!s) throw new Error(t('publish.agentNoSlug'));
    return s;
  };
  const workflowSlug = (id: string, slug?: string) => {
    const s = slug || opts.workflows?.find((x) => x.id === id)?.slug;
    if (!s) throw new Error(t('publish.workflowNoSlug'));
    return s;
  };
  const trigger =
    a.trigger.kind === 'schedule'
      ? { kind: 'schedule', cron: a.trigger.cron, timezone: a.trigger.timezone || 'Europe/Warsaw', ...(a.trigger.catchUp ? { catchUp: a.trigger.catchUp } : {}) }
      : a.trigger.kind === 'webhook'
        ? { kind: 'webhook', source: a.trigger.source, event: a.trigger.event, ...(a.trigger.filter ? { filter: a.trigger.filter } : {}) }
        : a.trigger.kind === 'poll'
          ? { kind: 'poll', source: a.trigger.source, event: a.trigger.event, intervalSeconds: a.trigger.intervalSeconds, ...(a.trigger.filter ? { filter: a.trigger.filter } : {}) }
          : { kind: 'event', event: a.trigger.event, ...(a.trigger.filter ? { filter: a.trigger.filter } : {}) };
  const actions = a.actions.map((act) => {
    const id = act.id ? { id: act.id } : {};
    switch (act.kind) {
      case 'run_agent':
        return {
          ...id,
          kind: 'run_agent',
          agentSlug: agentSlug(act.agentId, act.agentSlug),
          instruction: act.instruction,
          ...(act.postToChannelId ? { replyTo: { channelId: channel(act.postToChannelId) } } : {}),
          ...(act.noChangesMarker ? { noChangesMarker: act.noChangesMarker } : {}),
        };
      case 'run_workflow':
        return { ...id, kind: 'run_workflow', workflowSlug: workflowSlug(act.workflowId, act.workflowSlug), context: act.context ?? {} };
      case 'create_task':
        return {
          ...id,
          kind: 'create_task',
          projectId: project(act.projectId || a.projectId),
          title: act.title,
          description: act.description ?? '',
          priority: act.priority ?? 'none',
          labels: act.labels ?? [],
          ...(act.assignee && !UUID_RE.test(act.assignee.slugOrId) ? { assignee: act.assignee } : {}),
          ...(act.dedupeKey ? { dedupeKey: act.dedupeKey } : {}),
        };
      case 'post_message':
        return { ...id, kind: 'post_message', channelId: channel(act.channelId), body: act.body };
    }
  });
  return { schemaVersion: 1, trigger, actions, settings: [...settings.values()] };
}

// ---------------------------------------------------------------------------------------------
// Delivery (webhook / polling)
// ---------------------------------------------------------------------------------------------

export const POLL_INTERVALS: readonly { readonly seconds: number; readonly label: string }[] = [60, 120, 300, 900, 1800, 3600].map((seconds) => ({
  seconds,
  get label() {
    return describeIntervalSeconds(seconds);
  },
}));

export function deliveryTone(mode: DeliveryMode): 'success' | 'info' | 'warning' {
  return mode === 'none' ? 'warning' : mode === 'polling' ? 'info' : 'success';
}

/** One-line state of a poller for the UI. */
export function describePoller(
  p: { enabled: boolean; lastPolledAt: string | null; lastError: string | null; failures: number; lastEventCount: number; nextPollAt: string | null },
  now: number = Date.now(),
): string {
  if (!p.enabled) return t('poller.off');
  if (p.lastError) return p.failures > 1 ? t('poller.errorTimes', { times: p.failures, error: p.lastError }) : t('poller.error', { error: p.lastError });
  if (!p.lastPolledAt) return t('poller.waiting');
  const last = t('poller.last', { ago: timeAgo(p.lastPolledAt, now), events: t('poller.events', { count: p.lastEventCount }) });
  return p.nextPollAt ? t('poller.lastNext', { last, next: timeAgo(p.nextPollAt, now) }) : last;
}
