/** Pure helpers of the status bar (tested in status-bar.test.tsx). */
import type { DashboardData, DashboardDecisionKind, ProviderLimits, ProviderLimitWindow } from '@hive/contracts';
import { formatRenewsAt, formatRenewsIn, LIMIT_LEVEL_LABEL, limitLevel, remainingPercent, type LimitLevel } from '@/ui/limit-meter';
import type { HostMetrics } from '@/platform';
import { compatibilityTitle, missingLabels, type ContractState } from '@/lib/server-contract';
import { formatNumber, lazyRecord } from '@/lib/i18n';
import { statusBarMessages } from './messages';

/** Polish plural: 1 agent · 2–4 agenci · 5+ (and 12–14) agentów. */
export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

// ---- Claude limits ---------------------------------------------------------------------------------

export interface BarLimit {
  id: string;
  /** short label on the bar: "5 h", "Week" */
  short: string;
  label: string;
  left: number | null;
  level: LimitLevel;
  /** full sentence for the tooltip / screen readers */
  description: string;
}

const shortLabel = (id: string): string | undefined => (id === 'five_hour' || id === 'seven_day' ? statusBarMessages.t(`short.${id}`) : undefined);

/** the 5-hour and weekly windows (or the first two the provider reports) */
export function barLimits(limits: ProviderLimits | null | undefined, now = Date.now()): BarLimit[] {
  const windows = limits?.windows ?? [];
  const preferred = ['five_hour', 'seven_day'].map((id) => windows.find((w) => w.id === id)).filter((w): w is ProviderLimitWindow => !!w);
  const picked = preferred.length ? preferred : windows.slice(0, 2);
  return picked.map((w) => {
    const left = remainingPercent(w.usedPercent);
    const level = limitLevel(left);
    const renewsIn = formatRenewsIn(w.resetsAt, now);
    const renewsAt = formatRenewsAt(w.resetsAt, now);
    const value = left === null ? statusBarMessages.t('limit.unknown') : statusBarMessages.t('limit.left', { percent: left, level: LIMIT_LEVEL_LABEL[level].toLowerCase() });
    const renew = renewsIn ? `, ${renewsIn}${renewsAt ? ` (${renewsAt})` : ''}` : '';
    return { id: w.id, short: shortLabel(w.id) ?? w.label, label: w.label, left, level, description: `${w.label}: ${value}${renew}` };
  });
}

/** the worst level of the shown windows decides the item's tone */
export function worstLevel(levels: LimitLevel[]): LimitLevel {
  for (const l of ['critical', 'low', 'plenty'] as const) if (levels.includes(l)) return l;
  return 'unknown';
}

// ---- agents and runs -------------------------------------------------------------------------------

/** messages (mentions, DMs) have unread badges of their own — the bar counts what needs a decision */
const MESSAGE_KINDS: DashboardDecisionKind[] = ['mention', 'dm'];

export interface AgentsSummary {
  working: number;
  /** agents blocked on the viewer (approval, question) */
  blocked: number;
  /** approvals, workflow gates/reviews, human tasks, handoffs waiting for the viewer */
  decisions: number;
  /** PLQ-430: tool calls Hive5 allowed without asking the viewer today */
  autoDecided: number;
}

export function agentsSummary(data: Pick<DashboardData, 'counters' | 'decisions'> | null | undefined): AgentsSummary | null {
  if (!data) return null;
  const agents = data.counters.agents;
  return {
    working: agents?.working ?? 0,
    blocked: agents?.blocked ?? 0,
    decisions: data.decisions.filter((d) => !MESSAGE_KINDS.includes(d.kind)).length,
    autoDecided: data.counters.autoDecided?.today ?? 0,
  };
}

// ---- computer load ---------------------------------------------------------------------------------

export type LoadTone = 'ok' | 'high' | 'critical';

export function loadTone(percent: number): LoadTone {
  if (percent >= 90) return 'critical';
  if (percent >= 75) return 'high';
  return 'ok';
}

export function batteryTone(b: NonNullable<HostMetrics['battery']>): LoadTone {
  if (b.plugged) return 'ok';
  if (b.percent <= 10) return 'critical';
  if (b.percent <= 20) return 'high';
  return 'ok';
}

const GB = 1024 ** 3;

/** "12,4 GB" */
export function formatGb(bytes: number): string {
  return `${formatNumber(bytes / GB, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`;
}

export function memoryPercent(m: Pick<HostMetrics, 'memoryUsed' | 'memoryTotal'>): number {
  return m.memoryTotal > 0 ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : 0;
}

export function batteryText(b: NonNullable<HostMetrics['battery']>): string {
  const { t } = statusBarMessages;
  if (b.charging) return t('battery.charging', { percent: b.percent });
  if (b.plugged) return t('battery.plugged', { percent: b.percent });
  return t('battery.onBattery', { percent: b.percent });
}

// ---- connection ------------------------------------------------------------------------------------

export type ConnectionState = 'online' | 'connecting' | 'offline';

export function connectionState(ws: 'idle' | 'connecting' | 'open' | 'closed', browserOnline = true): ConnectionState {
  if (!browserOnline) return 'offline';
  if (ws === 'open') return 'online';
  if (ws === 'closed') return 'offline';
  return 'connecting';
}

export const CONNECTION_LABEL: Readonly<Record<ConnectionState, string>> = lazyRecord(['online', 'connecting', 'offline'], (s) => statusBarMessages.t(`connection.${s}`));

/** projects whose code index is being synced (from `knowledge.code.status` events) */
export function syncingRepos(prev: ReadonlyMap<string, string>, repo: { projectId: string; projectName: string; status: string }): Map<string, string> {
  const next = new Map(prev);
  if (repo.status === 'queued' || repo.status === 'syncing') next.set(repo.projectId, repo.projectName);
  else next.delete(repo.projectId);
  return next;
}

// ---- live region -----------------------------------------------------------------------------------

export interface Watched {
  connection: ConnectionState | null;
  limits: Record<string, LimitLevel>;
  battery: LoadTone | null;
}

/**
 * What is worth announcing to screen readers when the bar changes: the connection dropping or coming
 * back, a limit falling under 20 %, the battery running low. Nothing for ordinary ticks.
 */
export function announcements(prev: Watched, next: Watched, limitNames: Record<string, string> = {}): string[] {
  const out: string[] = [];
  const { t } = statusBarMessages;
  if (prev.connection && next.connection && prev.connection !== next.connection) {
    if (next.connection === 'offline') out.push(t('announce.lost'));
    else if (next.connection === 'online' && prev.connection === 'offline') out.push(t('announce.back'));
  }
  for (const [id, level] of Object.entries(next.limits)) {
    const before = prev.limits[id];
    if (level === 'critical' && before && before !== 'critical' && before !== 'unknown') out.push(t('announce.limitLow', { name: limitNames[id] ?? t('announce.claudeLimit') }));
  }
  if (next.battery && prev.battery && next.battery !== prev.battery && next.battery !== 'ok') out.push(next.battery === 'critical' ? t('announce.batteryCritical') : t('announce.batteryLow'));
  return out;
}

// ---- contract (PLQ-421) ---------------------------------------------------------------------------

/** tooltip lines about the client ↔ server contract; `short` = the word shown in the bar (or null) */
export function contractSummary(state: ContractState | null): { lines: string[]; short: string | null } {
  if (!state) return { lines: [], short: null };
  const { contract, compatibility, missing } = state;
  const title = compatibilityTitle(compatibility);
  const lines: string[] = [];
  const { t } = statusBarMessages;
  if (title) lines.push(title);
  else lines.push(t('contract.revision', { revision: contract.revision }));
  if (missing.length) lines.push(t('contract.missing', { list: missingLabels(missing).join(', ') }));
  else if (!contract.capabilities && compatibility.status !== 'ok') lines.push(t('contract.noCapabilities'));
  const short = compatibility.status === 'server-outdated' ? t('contract.serverOutdated') : compatibility.status === 'client-outdated' ? t('contract.clientOutdated') : null;
  return { lines, short };
}
