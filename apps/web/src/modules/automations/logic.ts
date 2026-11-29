import type { Json, JsonObject } from '@hive/contracts';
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

export const TRIGGER_LABEL: Record<TriggerKind, string> = { schedule: 'Harmonogram', webhook: 'Webhook integracji', poll: 'Odpytywanie integracji', event: 'Zdarzenie w Hive5' };

export const CATCH_UP_OPTIONS: { value: CatchUpPolicy; label: string; help: string }[] = [
  { value: 'once', label: 'Uruchom raz', help: 'Po przestoju serwera pominięte uruchomienia są nadrabiane jednym przebiegiem.' },
  { value: 'all', label: 'Uruchom wszystkie pominięte', help: 'Każde pominięte uruchomienie po kolei (najwyżej 24).' },
  { value: 'skip', label: 'Pomiń', help: 'Pominięte uruchomienia przepadają; następne o zwykłej porze.' },
];

export const DELIVERY_LABEL: Record<DeliveryMode, string> = {
  webhook: 'Webhook',
  polling: 'Odpytywanie',
  'webhook+polling': 'Webhook + odpytywanie',
  none: 'Brak dostarczania zdarzeń',
};

/** "co 5 min" for poll intervals given in seconds. */
export function describeIntervalSeconds(seconds: number): string {
  return seconds % 60 === 0 ? describeInterval(seconds / 60) : `co ${seconds} s`;
}
export const ACTION_LABEL: Record<ActionKind, string> = {
  run_agent: 'Uruchom agenta',
  run_workflow: 'Uruchom workflow',
  create_task: 'Utwórz zadanie',
  post_message: 'Wyślij wiadomość',
};
export const RUN_STATUS: Record<RunStatus, { label: string; tone: 'info' | 'success' | 'danger' | 'neutral' }> = {
  running: { label: 'W toku', tone: 'info' },
  succeeded: { label: 'Sukces', tone: 'success' },
  failed: { label: 'Błąd', tone: 'danger' },
  no_changes: { label: 'Brak zmian', tone: 'neutral' },
};
export const RUN_TRIGGER_LABEL = { schedule: 'harmonogram', webhook: 'webhook', event: 'zdarzenie', manual: 'ręcznie', poll: 'odpytywanie' } as const;
export const PRIORITY_LABEL = { none: 'Brak', low: 'Niski', medium: 'Średni', high: 'Wysoki', urgent: 'Pilny' } as const;

const EVERY_DAY = ['każdą niedzielę', 'każdy poniedziałek', 'każdy wtorek', 'każdą środę', 'każdy czwartek', 'każdy piątek', 'każdą sobotę'];

function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const mod10 = n % 10;
  const mod100 = n % 100;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

export function describeInterval(minutes: number): string {
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return d === 1 ? 'codziennie' : `co ${d} ${plural(d, 'dzień', 'dni', 'dni')}`;
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return h === 1 ? 'co godzinę' : `co ${h} ${plural(h, 'godzinę', 'godziny', 'godzin')}`;
  }
  return minutes === 1 ? 'co minutę' : `co ${minutes} ${plural(minutes, 'minutę', 'minuty', 'minut')}`;
}

/** Human description of a cron pattern for the simple cases, else the raw pattern. */
export function describeCron(cron: string): string {
  const parts = cron.trim().split(/\s+/);
  if (parts.length !== 5) return `cron: ${cron}`;
  const [min, hour, dom, month, dow] = parts as [string, string, string, string, string];
  const fixedTime = /^\d+$/.test(min) && /^\d+$/.test(hour);
  const time = fixedTime ? `${hour.padStart(2, '0')}:${min.padStart(2, '0')}` : '';
  if (fixedTime && dom === '*' && month === '*') {
    if (dow === '*') return `codziennie o ${time}`;
    if (dow === '1-5') return `w dni robocze o ${time}`;
    if (/^[0-6]$/.test(dow)) return `w ${EVERY_DAY[Number(dow)]} o ${time}`;
  }
  const every = /^\*\/(\d+)$/.exec(min);
  if (every && hour === '*' && dom === '*' && month === '*' && dow === '*') return describeInterval(Number(every[1]));
  if (min === '0' && hour === '*' && dom === '*' && month === '*' && dow === '*') return 'co godzinę';
  return `cron: ${cron}`;
}

export function describeTrigger(trigger: AutomationTriggerDef, options?: Pick<AutomationOptions, 'apps' | 'events'> | null): string {
  switch (trigger.kind) {
    case 'schedule': {
      const p = trigger.preset;
      if (p?.type === 'daily') return `Codziennie o ${p.time}`;
      if (p?.type === 'weekdays') return `W dni robocze o ${p.time}`;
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
      return `${app?.name ?? capitalize(trigger.source)}: ${label} (odpytywanie ${describeIntervalSeconds(trigger.intervalSeconds)})`;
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
      return `Agent ${lookup.agent?.(action.agentId) ?? action.agentSlug ?? 'nieznany'}${action.postToChannelId ? ` → #${lookup.channel?.(action.postToChannelId) ?? 'kanał'}` : ''}`;
    case 'run_workflow':
      return `Workflow ${lookup.workflow?.(action.workflowId) ?? action.workflowSlug ?? 'nieznany'}`;
    case 'create_task':
      return `Zadanie „${action.title}”${action.projectId && !action.projectId.includes('{{') ? ` w ${lookup.project?.(action.projectId) ?? 'projekcie'}` : ''}`;
    case 'post_message':
      return `Wiadomość na #${lookup.channel?.(action.channelId) ?? 'kanał'}`;
  }
}

// ---------------------------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------------------------

const rtf = new Intl.RelativeTimeFormat('pl', { numeric: 'auto' });

export function timeAgo(iso: string | null | undefined, now: number = Date.now()): string {
  if (!iso) return '—';
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 45) return diff < 0 ? 'przed chwilą' : 'za chwilę';
  if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
  return new Date(iso).toLocaleDateString('pl-PL');
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('pl-PL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function duration(start: string, end: string | null): string {
  if (!end) return '';
  const ms = new Date(end).getTime() - new Date(start).getTime();
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
  return `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`;
}

// ---------------------------------------------------------------------------------------------
// Filters (editor rows ↔ JSON filter)
// ---------------------------------------------------------------------------------------------

export const FILTER_OPS = [
  { op: 'eq', label: 'równa się' },
  { op: 'ne', label: 'różne od' },
  { op: 'in', label: 'jedno z (po przecinku)' },
  { op: 'contains', label: 'zawiera' },
  { op: 'regex', label: 'pasuje do wyrażenia' },
  { op: 'gt', label: 'większe niż' },
  { op: 'lt', label: 'mniejsze niż' },
  { op: 'exists', label: 'jest ustawione' },
] as const;
export type FilterOp = (typeof FILTER_OPS)[number]['op'];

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
    const raw = d.filterJson.trim();
    filter = raw ? (JSON.parse(raw) as JsonObject) : undefined;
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
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isRef = (v: string | undefined) => !!v && (UUID_RE.test(v) || v.includes('{{'));

/** Client-side validation (Polish messages keyed by field). The server validates again. */
export function validateDraft(d: Draft): Record<string, string> {
  const e: Record<string, string> = {};
  if (!d.name.trim()) e['name'] = 'Podaj nazwę automatyzacji';
  if (d.triggerKind === 'schedule') {
    if ((d.schedule.preset === 'daily' || d.schedule.preset === 'weekdays') && !/^([01]\d|2[0-3]):[0-5]\d$/.test(d.schedule.time)) e['schedule'] = 'Godzina w formacie HH:MM';
    if (d.schedule.preset === 'interval' && (!Number.isInteger(d.schedule.minutes) || d.schedule.minutes < 1)) e['schedule'] = 'Interwał to co najmniej 1 minuta';
    if (d.schedule.preset === 'cron' && d.schedule.cron.trim().split(/\s+/).length < 5) e['schedule'] = 'Wyrażenie cron ma 5 pól, np. 0 9 * * 1-5';
  } else {
    if ((d.triggerKind === 'webhook' || d.triggerKind === 'poll') && (!d.webhook.source || !d.webhook.event.trim())) e['trigger'] = 'Wybierz integrację i zdarzenie';
    if (d.triggerKind === 'poll' && (!Number.isFinite(d.poll.intervalMinutes) || d.poll.intervalMinutes < 1 || d.poll.intervalMinutes > 7 * 24 * 60)) e['poll'] = 'Odpytuj co 1 minutę – 7 dni';
    if (d.triggerKind === 'event' && !d.event.event.trim()) e['trigger'] = 'Wybierz zdarzenie';
    if (d.filterJson !== null && d.filterJson.trim()) {
      try {
        const v = JSON.parse(d.filterJson) as unknown;
        if (!v || typeof v !== 'object' || Array.isArray(v)) e['filter'] = 'Filtr musi być obiektem JSON';
      } catch {
        e['filter'] = 'Niepoprawny JSON filtra';
      }
    }
  }
  if (d.actions.length === 0) e['actions'] = 'Dodaj co najmniej jedną akcję';
  d.actions.forEach((a, i) => {
    const k = `action.${i}`;
    if (a.kind === 'run_agent') {
      if (!a.agentId && !a.agentSlug) e[k] = 'Wybierz agenta';
      else if (!a.instruction.trim()) e[k] = 'Podaj instrukcję dla agenta';
    } else if (a.kind === 'run_workflow') {
      if (!a.workflowId && !a.workflowSlug) e[k] = 'Wybierz workflow';
    } else if (a.kind === 'create_task') {
      if (!a.title.trim()) e[k] = 'Podaj tytuł zadania';
      else if (a.projectId && !isRef(a.projectId)) e[k] = 'Niepoprawny projekt';
      else if (!a.projectId && !d.projectId && d.triggerKind === 'schedule') e[k] = 'Wybierz projekt zadania';
    } else if (a.kind === 'post_message') {
      if (!isRef(a.channelId)) e[k] = 'Wybierz kanał';
      else if (!a.body.trim()) e[k] = 'Podaj treść wiadomości';
    }
  });
  return e;
}

// ---------------------------------------------------------------------------------------------
// Quick-start templates (match the catalog automations)
// ---------------------------------------------------------------------------------------------

export const TEMPLATES = {
  digest: {
    title: 'Codzienny digest',
    description: 'Agent podsumowuje dzień o 9:00 i publikuje na kanale — bez wpisu, gdy nic się nie działo.',
    apply(d: Draft): Draft {
      return {
        ...d,
        name: 'Codzienny digest o 9:00',
        triggerKind: 'schedule',
        schedule: { ...d.schedule, preset: 'weekdays', time: '09:00' },
        actions: [
          { kind: 'run_agent', agentId: '', instruction: 'Przygotuj krótki digest zespołu z ostatniej doby: nowe i zamknięte zadania, otwarte PR, nowe błędy. Podaj linki.', postToChannelId: '' },
        ],
      };
    },
  },
  sentry: {
    title: 'Nowy błąd w Sentry → zadanie + bugfix',
    description: 'Każdy nowy błąd tworzy zadanie „Weryfikacja przyczyny i poprawka” i uruchamia workflow bugfix.',
    apply(d: Draft): Draft {
      return {
        ...d,
        name: 'Nowy błąd w Sentry → zadanie + workflow bugfix',
        triggerKind: 'webhook',
        webhook: { source: 'sentry', event: 'issue.created' },
        filters: [{ path: 'issue.level', op: 'in', value: 'error, fatal' }],
        filterJson: null,
        dedupeKey: '{{issue.id}}',
        actions: [
          {
            kind: 'create_task',
            projectId: '',
            title: 'Weryfikacja przyczyny i poprawka: {{issue.title}}',
            description: 'Błąd w Sentry: [{{issue.shortId}}]({{issue.url}})\n\n- Poziom: {{issue.level}}\n- Wystąpienia: {{issue.count}}\n- Miejsce: {{issue.culprit}}',
            priority: 'high',
            labels: ['bug', 'sentry'],
          },
          { kind: 'run_workflow', workflowId: '' },
        ],
      };
    },
  },
  review: {
    title: 'Nowy PR → Code Reviewer',
    description: 'Agent robi review każdego nowego pull requesta i publikuje komentarz w GitHub.',
    apply(d: Draft): Draft {
      return {
        ...d,
        name: 'Nowy PR → Code Reviewer',
        triggerKind: 'webhook',
        webhook: { source: 'github', event: 'pull_request.opened' },
        filters: [{ path: 'pr.draft', op: 'ne', value: 'true' }],
        filterJson: null,
        dedupeKey: '',
        actions: [
          {
            kind: 'run_agent',
            agentId: '',
            instruction: 'Zrób code review PR #{{pr.number}} „{{pr.title}}” w {{repo}} ({{pr.url}}). Pobierz diff narzędziem github_get_pr_diff i opublikuj review narzędziem github_create_review.',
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
    settings.set('projectId', { key: 'projectId', label: 'Projekt', type: 'project', required: true });
    return '{{settings.projectId}}';
  };
  const channel = (v: string | undefined | null) => {
    if (!v || !UUID_RE.test(v)) return v ?? '';
    settings.set('channelId', { key: 'channelId', label: 'Kanał', type: 'channel', required: true });
    return '{{settings.channelId}}';
  };
  const agentSlug = (id: string, slug?: string) => {
    const s = slug || opts.agents?.find((x) => x.id === id)?.slug;
    if (!s) throw new Error('Akcja „Uruchom agenta” wskazuje agenta, którego nie można opublikować (brak slugu)');
    return s;
  };
  const workflowSlug = (id: string, slug?: string) => {
    const s = slug || opts.workflows?.find((x) => x.id === id)?.slug;
    if (!s) throw new Error('Akcja „Uruchom workflow” wskazuje workflow bez slugu');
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

export const POLL_INTERVALS: { seconds: number; label: string }[] = [
  { seconds: 60, label: 'co minutę' },
  { seconds: 120, label: 'co 2 minuty' },
  { seconds: 300, label: 'co 5 minut' },
  { seconds: 900, label: 'co 15 minut' },
  { seconds: 1800, label: 'co 30 minut' },
  { seconds: 3600, label: 'co godzinę' },
];

export function deliveryTone(mode: DeliveryMode): 'success' | 'info' | 'warning' {
  return mode === 'none' ? 'warning' : mode === 'polling' ? 'info' : 'success';
}

/** One-line state of a poller for the UI. */
export function describePoller(
  p: { enabled: boolean; lastPolledAt: string | null; lastError: string | null; failures: number; lastEventCount: number; nextPollAt: string | null },
  now: number = Date.now(),
): string {
  if (!p.enabled) return 'Wyłączone';
  if (p.lastError) return `Błąd${p.failures > 1 ? ` (${p.failures}×)` : ''}: ${p.lastError}`;
  if (!p.lastPolledAt) return 'Czeka na pierwsze odpytanie (zapamięta stan początkowy)';
  const events = p.lastEventCount === 1 ? '1 nowe zdarzenie' : `${p.lastEventCount} nowych zdarzeń`;
  return `Ostatnio ${timeAgo(p.lastPolledAt, now)} · ${events}${p.nextPollAt ? ` · następne ${timeAgo(p.nextPollAt, now)}` : ''}`;
}
