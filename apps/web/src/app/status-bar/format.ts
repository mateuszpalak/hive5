import { waitingDecisions, type DashboardData, type DeviceLoad, type ProviderLimits, type ProviderLimitWindow } from '@hive/contracts';
import { currentUsedPercent, formatRenewsAt, formatRenewsIn, LIMIT_LEVEL_LABEL, limitLevel, remainingPercent, type LimitLevel } from '@/ui/limit-meter';
import type { HostMetrics } from '@/platform';
import { compatibilityTitle, missingLabels, type ContractState } from '@/lib/server-contract';
import { formatNumber, formatTime, lazyRecord } from '@/lib/i18n';
import { statusBarMessages } from './messages';

export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const dd = n % 100;
  return d >= 2 && d <= 4 && (dd < 12 || dd > 14) ? few : many;
}

export interface BarLimit {
  id: string;
  short: string;
  label: string;
  left: number | null;
  used: number | null;
  level: LimitLevel;
  renewsIn: string;
  renewsAt: string;
  updated: string;
  description: string;
}

const shortLabel = (id: string): string | undefined => (id === 'five_hour' || id === 'seven_day' ? statusBarMessages.t(`short.${id}`) : undefined);

export function barLimits(limits: ProviderLimits | null | undefined, now = Date.now()): BarLimit[] {
  const windows = limits?.windows ?? [];
  const preferred = ['five_hour', 'seven_day'].map((id) => windows.find((w) => w.id === id)).filter((w): w is ProviderLimitWindow => !!w);
  const picked = preferred.length ? preferred : windows.slice(0, 2);
  return picked.map((w) => {
    const left = remainingPercent(currentUsedPercent(w.usedPercent, w.resetsAt, now));
    const level = limitLevel(left);
    const renewsIn = formatRenewsIn(w.resetsAt, now);
    const renewsAt = formatRenewsAt(w.resetsAt, now);
    const value = left === null ? statusBarMessages.t('limit.unknown') : statusBarMessages.t('limit.used', { percent: 100 - left, level: LIMIT_LEVEL_LABEL[level].toLowerCase() });
    const renew = renewsIn ? `, ${renewsIn}${renewsAt ? ` (${renewsAt})` : ''}` : '';
    const fetched = limits?.fetchedAt ? new Date(limits.fetchedAt) : null;
    const updated = fetched && Number.isFinite(fetched.getTime()) ? statusBarMessages.t('limit.updated', { time: formatTime(fetched) }) : '';
    return {
      id: w.id,
      short: shortLabel(w.id) ?? w.label,
      label: w.label,
      left,
      used: left === null ? null : 100 - left,
      level,
      renewsIn,
      renewsAt,
      updated,
      description: `${w.label}: ${value}${renew}${updated ? `. ${updated}` : ''}`,
    };
  });
}

export interface AgentsSummary {
  working: number;
  blocked: number;
  decisions: number;
  autoDecided: number;
}

export function agentsSummary(data: Pick<DashboardData, 'counters' | 'decisions'> | null | undefined): AgentsSummary | null {
  if (!data) return null;
  const agents = data.counters.agents;
  return {
    working: agents?.working ?? 0,
    blocked: agents?.blocked ?? 0,
    decisions: waitingDecisions(data.decisions).length,
    autoDecided: data.counters.autoDecided?.today ?? 0,
  };
}

export type LoadTone = 'ok' | 'high' | 'critical';

export const LIMIT_TONE: Record<LimitLevel, LoadTone> = { plenty: 'ok', low: 'high', critical: 'critical', unknown: 'ok' };

export function loadTone(percent: number): LoadTone {
  if (percent >= 90) return 'critical';
  if (percent >= 75) return 'high';
  return 'ok';
}

export function worthShowing<T extends { percent: number; tone: LoadTone }>(readings: readonly T[]): T[] {
  const warnings = readings.filter((r) => r.tone !== 'ok');
  if (warnings.length > 0) return warnings;
  const fullest = readings.reduce<T | null>((top, r) => (!top || r.percent > top.percent ? r : top), null);
  return fullest ? [fullest] : [];
}

export function batteryTone(b: NonNullable<HostMetrics['battery']>): LoadTone {
  if (b.plugged) return 'ok';
  if (b.percent <= 10) return 'critical';
  if (b.percent <= 20) return 'high';
  return 'ok';
}

const GB = 1024 ** 3;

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

export type ConnectionState = 'online' | 'connecting' | 'offline';

export function connectionState(ws: 'idle' | 'connecting' | 'open' | 'closed', browserOnline = true): ConnectionState {
  if (!browserOnline) return 'offline';
  if (ws === 'open') return 'online';
  if (ws === 'closed') return 'offline';
  return 'connecting';
}

export const CONNECTION_LABEL: Readonly<Record<ConnectionState, string>> = lazyRecord(['online', 'connecting', 'offline'], (s) => statusBarMessages.t(`connection.${s}`));

export function syncingRepos(prev: ReadonlyMap<string, string>, repo: { projectId: string; projectName: string; status: string }): Map<string, string> {
  const next = new Map(prev);
  if (repo.status === 'queued' || repo.status === 'syncing') next.set(repo.projectId, repo.projectName);
  else next.delete(repo.projectId);
  return next;
}

export interface Watched {
  connection: ConnectionState | null;
  limits: Record<string, LimitLevel>;
  battery: LoadTone | null;
}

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

export function contractSummary(state: ContractState | null): { lines: string[]; short: string | null } {
  if (!state) return { lines: [], short: null };
  const { contract, compatibility, missing } = state;
  const title = compatibilityTitle(compatibility);
  const lines: string[] = [];
  const { t } = statusBarMessages;
  if (title) lines.push(title);
  if (missing.length) lines.push(t('contract.missing', { list: missingLabels(missing).join(', ') }));
  else if (!contract.capabilities && compatibility.status !== 'ok') lines.push(t('contract.noCapabilities'));
  const short = compatibility.status === 'server-outdated' ? t('contract.serverOutdated') : compatibility.status === 'client-outdated' ? t('contract.clientOutdated') : null;
  return { lines, short };
}

export interface MachineLine {
  deviceId: string;
  name: string;
  cpu: number | null;
  ram: number | null;
  text: string;
}

export interface MachinesSummary {
  online: number;
  busiest: MachineLine | null;
  lines: MachineLine[];
}

const loadOf = (m: MachineLine): number => Math.max(m.cpu ?? 0, m.ram ?? 0);

export function machinesSummary(machines: readonly DeviceLoad[]): MachinesSummary {
  const { t } = statusBarMessages;
  const lines = machines.map((m): MachineLine => {
    if (!m.metrics) {
      const text = !m.reportsMetrics ? t('machines.unknown', { name: m.name }) : t('machines.waiting', { name: m.name });
      return { deviceId: m.deviceId, name: m.name, cpu: null, ram: null, text };
    }
    const cpu = Math.round(m.metrics.cpuPercent);
    const ram = memoryPercent(m.metrics);
    const text = t('machines.line', { name: m.name, cpu, ram, used: formatGb(m.metrics.memoryUsed), total: formatGb(m.metrics.memoryTotal) });
    return { deviceId: m.deviceId, name: m.name, cpu, ram, text };
  });
  const measured = lines.filter((l) => l.cpu !== null);
  const busiest = measured.reduce<MachineLine | null>((top, l) => (!top || loadOf(l) > loadOf(top) ? l : top), null);
  return { online: machines.length, busiest, lines: [...measured].sort((a, b) => loadOf(b) - loadOf(a)).concat(lines.filter((l) => l.cpu === null)) };
}
