/** Pure helpers of the status bar (tested in status-bar.test.tsx). */
import type { DashboardData, DashboardDecisionKind, ProviderLimits, ProviderLimitWindow } from '@hive/contracts';
import { formatRenewsAt, formatRenewsIn, LIMIT_LEVEL_LABEL, limitLevel, remainingPercent, type LimitLevel } from '@/ui/limit-meter';
import type { HostMetrics } from '@/platform';
import { compatibilityTitle, missingLabels, type ContractState } from '@/lib/server-contract';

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
  /** short label on the bar: „5 h”, „Tydzień” */
  short: string;
  label: string;
  left: number | null;
  level: LimitLevel;
  /** full sentence for the tooltip / screen readers */
  description: string;
}

const SHORT: Record<string, string> = { five_hour: '5 h', seven_day: 'Tydzień' };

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
    const value = left === null ? 'brak danych' : `zostało ${left}%, ${LIMIT_LEVEL_LABEL[level].toLowerCase()}`;
    const renew = renewsIn ? `, ${renewsIn}${renewsAt ? ` (${renewsAt})` : ''}` : '';
    return { id: w.id, short: SHORT[w.id] ?? w.label, label: w.label, left, level, description: `${w.label}: ${value}${renew}` };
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

/** „12,4 GB” */
export function formatGb(bytes: number): string {
  return `${(bytes / GB).toLocaleString('pl-PL', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} GB`;
}

export function memoryPercent(m: Pick<HostMetrics, 'memoryUsed' | 'memoryTotal'>): number {
  return m.memoryTotal > 0 ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : 0;
}

export function batteryText(b: NonNullable<HostMetrics['battery']>): string {
  if (b.charging) return `Bateria ${b.percent}%, ładuje się`;
  if (b.plugged) return `Bateria ${b.percent}%, zasilacz podłączony`;
  return `Bateria ${b.percent}%, praca na baterii`;
}

// ---- connection ------------------------------------------------------------------------------------

export type ConnectionState = 'online' | 'connecting' | 'offline';

export function connectionState(ws: 'idle' | 'connecting' | 'open' | 'closed', browserOnline = true): ConnectionState {
  if (!browserOnline) return 'offline';
  if (ws === 'open') return 'online';
  if (ws === 'closed') return 'offline';
  return 'connecting';
}

export const CONNECTION_LABEL: Record<ConnectionState, string> = {
  online: 'Połączono',
  connecting: 'Łączenie…',
  offline: 'Brak połączenia',
};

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
  if (prev.connection && next.connection && prev.connection !== next.connection) {
    if (next.connection === 'offline') out.push('Utracono połączenie z serwerem Hive5');
    else if (next.connection === 'online' && prev.connection === 'offline') out.push('Połączenie z serwerem Hive5 przywrócone');
  }
  for (const [id, level] of Object.entries(next.limits)) {
    const before = prev.limits[id];
    if (level === 'critical' && before && before !== 'critical' && before !== 'unknown') out.push(`${limitNames[id] ?? 'Limit Claude'}: zostało mniej niż 20%`);
  }
  if (next.battery && prev.battery && next.battery !== prev.battery && next.battery !== 'ok') out.push(next.battery === 'critical' ? 'Bateria prawie rozładowana' : 'Niski poziom baterii');
  return out;
}

// ---- contract (PLQ-421) ---------------------------------------------------------------------------

/** tooltip lines about the client ↔ server contract; `short` = the word shown in the bar (or null) */
export function contractSummary(state: ContractState | null): { lines: string[]; short: string | null } {
  if (!state) return { lines: [], short: null };
  const { contract, compatibility, missing } = state;
  const title = compatibilityTitle(compatibility);
  const lines: string[] = [];
  if (title) lines.push(title);
  else lines.push(`Kontrakt API: wersja ${contract.revision}`);
  if (missing.length) lines.push(`Serwer nie obsługuje: ${missingLabels(missing).join(', ')}`);
  else if (!contract.capabilities && compatibility.status !== 'ok') lines.push('Serwer nie podaje, które funkcje obsługuje — nowsze funkcje mogą nie działać');
  const short = compatibility.status === 'server-outdated' ? 'Serwer do aktualizacji' : compatibility.status === 'client-outdated' ? 'Zaktualizuj aplikację' : null;
  return { lines, short };
}
