import { AGENT_PERMISSION_LABELS, type AgentPermissionMode, type RunStatus, type TokenUsage } from '@hive/contracts';
import type { BadgeTone } from '@/ui';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '';
  const diff = now - t;
  if (diff < MIN) return 'przed chwilą';
  if (diff < HOUR) return `${Math.floor(diff / MIN)} min temu`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} godz. temu`;
  if (diff < 2 * DAY) return 'wczoraj';
  return new Date(t).toLocaleDateString('pl-PL', { day: 'numeric', month: 'short', year: diff > 300 * DAY ? 'numeric' : undefined });
}

export function duration(startIso: string, endIso: string | null, now = Date.now()): string {
  const ms = (endIso ? Date.parse(endIso) : now) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < MIN) return `${Math.max(1, Math.round(ms / 1000))} s`;
  if (ms < HOUR) return `${Math.floor(ms / MIN)} min ${Math.round((ms % MIN) / 1000)} s`;
  return `${Math.floor(ms / HOUR)} godz. ${Math.round((ms % HOUR) / MIN)} min`;
}

export const RUN_STATUS: Record<RunStatus, { label: string; tone: BadgeTone }> = {
  queued: { label: 'W kolejce', tone: 'neutral' },
  running: { label: 'W toku', tone: 'info' },
  blocked: { label: 'Czeka na decyzję', tone: 'waiting' },
  waiting_for_runner: { label: 'Czeka na urządzenie', tone: 'warning' },
  succeeded: { label: 'Zakończony', tone: 'success' },
  failed: { label: 'Błąd', tone: 'danger' },
  cancelled: { label: 'Anulowany', tone: 'neutral' },
};

export const PERMISSIONS: Record<AgentPermissionMode, { label: string; description: string }> = AGENT_PERMISSION_LABELS;

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} tys.`;
  return `${(n / 1_000_000).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} mln`;
}

export function formatUsage(u: TokenUsage | null): string {
  if (!u) return '';
  const tokens = u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  const parts = [`${formatTokens(tokens)} tokenów`];
  if (u.costUsd) parts.push(`≈ $${u.costUsd.toFixed(u.costUsd < 0.1 ? 3 : 2)}`);
  return parts.join(' · ');
}

/** Short preview of a tool input / output for the transcript. */
/** List title of a run: its `context.runTitle` (e.g. "Mention in #channel: …"), else the prompt. */
export function runTitle(run: { prompt: string; context?: { runTitle?: unknown } | null }, max = 140): string {
  const t = run.context?.runTitle;
  return preview(typeof t === 'string' && t.trim() ? t : run.prompt, max);
}

export function preview(value: unknown, max = 160): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

export function pretty(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

export const AVATAR_SUGGESTIONS = ['🤖', '🧠', '🔍', '🛠️', '🧪', '📋', '🐞', '🚀', '🦉', '🐝', '✍️', '📊'];

// ---- v3 (PLAN §15.1 p.8, p.13) -----------------------------------------------------------------

/** Polish plural of "file": 1 plik · 2 pliki · 5 plików */
export function plural(count: number, one: string, few: string, many: string): string {
  const abs = Math.abs(count);
  if (abs === 1) return one;
  const mod10 = abs % 10;
  const mod100 = abs % 100;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? few : many;
}

export const countOf = (count: number, one: string, few: string, many: string): string => `${count.toLocaleString('pl-PL')} ${plural(count, one, few, many)}`;

/** "$0,042" / "$1,25" (USD, Polish decimal comma); `partial` = some turns had no cost data */
export function formatCost(usd: number, partial = false): string {
  const digits = usd > 0 && usd < 0.1 ? 3 : 2;
  const text = `$${usd.toLocaleString('pl-PL', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
  return partial ? `≥ ${text}` : text;
}

export interface UsageTotalsLike {
  turns: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd: number;
  costPartial: boolean;
}

export const totalTokens = (t: Pick<UsageTotalsLike, 'inputTokens' | 'outputTokens' | 'cacheReadTokens' | 'cacheWriteTokens'>): number =>
  t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens;

// ---- idea W1: the work block under a chat reply ------------------------------------------------

/** "0,4 s" · "12 s" · "3 min 5 s" · "1 godz. 2 min" */
export function shortDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 10_000) return `${(Math.max(ms, 100) / 1000).toLocaleString('pl-PL', { maximumFractionDigits: 1 })} s`;
  if (ms < MIN) return `${Math.round(ms / 1000)} s`;
  if (ms < HOUR) {
    const s = Math.round((ms % MIN) / 1000);
    return s ? `${Math.floor(ms / MIN)} min ${s} s` : `${Math.floor(ms / MIN)} min`;
  }
  return `${Math.floor(ms / HOUR)} godz. ${Math.round((ms % HOUR) / MIN)} min`;
}

export function spanMs(startIso: string, endIso: string | null, now = Date.now()): number {
  return (endIso ? Date.parse(endIso) : now) - Date.parse(startIso);
}

/** "14:02:07" */
export function clockTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** "3 turns · 12.3k tokens · $0.042" (Polish UI: "3 tury · 12,3 tys. tokenów · $0,042") */
export function formatTotals(t: UsageTotalsLike): string {
  if (!t.turns) return 'Brak zużycia';
  const parts = [countOf(t.turns, 'tura', 'tury', 'tur'), `${formatTokens(totalTokens(t))} tokenów`];
  if (t.costUsd > 0 || !t.costPartial) parts.push(formatCost(t.costUsd, t.costPartial));
  return parts.join(' · ');
}
