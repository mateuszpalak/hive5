import { isWaitingDecision, type DashboardActivityItem, type DashboardData, type DashboardDecision } from '@hive/contracts';
import { dashboardMessages } from './messages';

export type RecapGroupId = 'failed' | 'waiting' | 'handoffs' | 'messages' | 'done' | 'knowledge';
export type RecapTone = 'danger' | 'warning' | 'success' | 'info';

export interface RecapItem {
  key: string;
  title: string;
  detail?: string;
  link: string;
  at: string;
  count: number;
}

export interface RecapGroup {
  id: RecapGroupId;
  label: string;
  tone: RecapTone;
  items: RecapItem[];
  total: number;
  events: number;
}

const group = (id: RecapGroupId, tone: RecapTone) => ({
  id,
  tone,
  get label() {
    return dashboardMessages.t(`recap.${id}`);
  },
});

export const RECAP_GROUPS: { id: RecapGroupId; readonly label: string; tone: RecapTone }[] = [
  group('failed', 'danger'),
  group('waiting', 'warning'),
  group('handoffs', 'warning'),
  group('messages', 'info'),
  group('done', 'success'),
  group('knowledge', 'info'),
];

export const RECAP_DEFAULT_HOURS = 24;
export const RECAP_MAX_DAYS = 7;

export function recapSince(seenAt: string | undefined, now: Date = new Date()): { since: string; marked: boolean } {
  const floor = now.getTime() - RECAP_MAX_DAYS * 86_400_000;
  const seen = seenAt ? Date.parse(seenAt) : NaN;
  if (Number.isFinite(seen)) return { since: new Date(Math.max(seen, floor)).toISOString(), marked: true };
  return { since: new Date(now.getTime() - RECAP_DEFAULT_HOURS * 3_600_000).toISOString(), marked: false };
}

const subject = (title: string) => title.replace(/:\s*[^:]*$/, '').trim() || title;

function activityGroup(a: DashboardActivityItem): RecapGroupId | null {
  if (a.status === 'failed') return 'failed';
  if (a.status === 'cancelled') return null;
  switch (a.kind) {
    case 'handoff':
      return 'handoffs';
    case 'artifact':
    case 'knowledge':
      return 'knowledge';
    default:
      return 'done';
  }
}

function activityCollapseKey(a: DashboardActivityItem, group: RecapGroupId): string {
  if ((group === 'done' || group === 'failed') && (a.kind === 'agent_finished' || a.kind === 'workflow_finished' || a.kind === 'deploy')) return `${group}:${a.kind}:${subject(a.title)}`;
  return `${group}:${a.kind}:${a.title}|${a.detail ?? ''}`;
}

function decisionGroup(d: DashboardDecision): RecapGroupId {
  if (!isWaitingDecision(d)) return 'messages';
  return d.kind === 'handoff' ? 'handoffs' : 'waiting';
}

function decisionCollapseKey(d: DashboardDecision): string {
  if (!isWaitingDecision(d) && d.ref['channelId']) return `messages:${d.ref['channelId']}`;
  return d.key;
}

const COUNT_DETAIL: Partial<Record<RecapGroupId, (n: number) => string>> = {
  messages: (n) => dashboardMessages.t('recap.newMessages', { count: n }),
};

export function buildRecap(data: Pick<DashboardData, 'decisions' | 'activity'>, since: string, limit = 5): RecapGroup[] {
  const sinceMs = Date.parse(since);
  const after = (iso: string) => Date.parse(iso) > sinceMs;
  const rows = new Map<RecapGroupId, Map<string, RecapItem>>();
  const add = (group: RecapGroupId, collapse: string, item: Omit<RecapItem, 'count'>) => {
    const g = rows.get(group) ?? new Map<string, RecapItem>();
    rows.set(group, g);
    const prev = g.get(collapse);
    if (!prev) g.set(collapse, { ...item, count: 1 });
    else g.set(collapse, prev.at >= item.at ? { ...prev, count: prev.count + 1 } : { ...item, count: prev.count + 1 });
  };

  const latestRunOf = new Map<string, DashboardActivityItem>();
  for (const a of data.activity) {
    if (!a.key.startsWith('workflow_run:')) continue;
    const prev = latestRunOf.get(subject(a.title));
    if (!prev || prev.at < a.at) latestRunOf.set(subject(a.title), a);
  }

  const seen = new Set<string>();
  for (const a of data.activity) {
    if (seen.has(a.key) || !after(a.at)) continue;
    seen.add(a.key);
    const group = activityGroup(a);
    if (!group) continue;
    if (group === 'failed' && a.key.startsWith('workflow_run:') && latestRunOf.get(subject(a.title))?.status === 'succeeded') continue;
    add(group, activityCollapseKey(a, group), { key: a.key, title: a.title, ...(a.detail ? { detail: a.detail } : {}), link: a.link, at: a.at });
  }
  for (const d of data.decisions) {
    if (seen.has(d.key) || !after(d.createdAt)) continue;
    seen.add(d.key);
    add(decisionGroup(d), decisionCollapseKey(d), { key: d.key, title: d.title, ...(d.detail ? { detail: d.detail } : {}), link: d.link, at: d.createdAt });
  }

  const out: RecapGroup[] = [];
  for (const g of RECAP_GROUPS) {
    const list = [...(rows.get(g.id)?.values() ?? [])]
      .map((r) => (r.count > 1 && COUNT_DETAIL[g.id] ? { ...r, detail: COUNT_DETAIL[g.id]!(r.count) } : r))
      .sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    if (list.length) out.push({ id: g.id, label: g.label, tone: g.tone, items: list.slice(0, limit), total: list.length, events: list.reduce((n, r) => n + r.count, 0) });
  }
  return out;
}

export function withoutWaiting<D extends Pick<DashboardData, 'decisions'>>(data: D): D {
  return { ...data, decisions: data.decisions.filter((d) => !isWaitingDecision(d)) };
}

export function recapCount(groups: RecapGroup[]): number {
  return groups.reduce((n, g) => n + g.events, 0);
}

export type RecapRow = RecapItem & { group: RecapGroupId };

export function recapRows(groups: RecapGroup[]): RecapRow[] {
  return groups.flatMap((g) => g.items.map((it) => ({ ...it, group: g.id }))).sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}
