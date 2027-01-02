import {
  AGENT_ACTIVITY_VERB_LABELS,
  AGENT_INVOCATION_MODES,
  AGENT_PERMISSION_LABELS,
  RUN_PAYER_RULE_LABELS,
  RUN_TRIGGER_KINDS,
  type AgentActivityRow,
  type AgentActivityVerb,
  type AgentWorkTool,
  type AgentInvocationMode,
  type AgentPermissionMode,
  type RunPayerRule,
  type RunPrivateView,
  type RunStatus,
  type RunTriggerKind,
  type TokenUsage,
  runDisplayTitle,
} from '@hive/contracts';
import { formatDate, formatNumber, formatTime, lazyRecord, serverMessageText, serverText } from '@/shell';
import type { BadgeTone } from '@/ui';
import { agentsMessages } from './messages';
import { runMessages } from './run.messages';

const { t } = agentsMessages;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export function relativeTime(iso: string | null, now = Date.now()): string {
  if (!iso) return '';
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  const diff = now - at;
  if (diff < MIN) return t('justNow');
  if (diff < HOUR) return t('minutesAgo', { n: Math.floor(diff / MIN) });
  if (diff < DAY) return t('hoursAgo', { n: Math.floor(diff / HOUR) });
  if (diff < 2 * DAY) return t('yesterday');
  return formatDate(at, { day: 'numeric', month: 'short', year: diff > 300 * DAY ? 'numeric' : undefined });
}

export function duration(startIso: string, endIso: string | null, now = Date.now()): string {
  const ms = (endIso ? Date.parse(endIso) : now) - Date.parse(startIso);
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < MIN) return t('duration.s', { s: Math.max(1, Math.round(ms / 1000)) });
  if (ms < HOUR) return t('duration.ms', { m: Math.floor(ms / MIN), s: Math.round((ms % MIN) / 1000) });
  return t('duration.hm', { h: Math.floor(ms / HOUR), m: Math.round((ms % HOUR) / MIN) });
}

const RUN_TONES: Record<RunStatus, BadgeTone> = {
  queued: 'neutral',
  running: 'info',
  blocked: 'waiting',
  waiting_for_runner: 'warning',
  succeeded: 'success',
  failed: 'danger',
  cancelled: 'neutral',
};

export const RUN_STATUS = Object.fromEntries(
  (Object.keys(RUN_TONES) as RunStatus[]).map((s) => [
    s,
    {
      get label() {
        return t(`runStatus.${s}`);
      },
      tone: RUN_TONES[s],
    },
  ]),
) as Readonly<Record<RunStatus, { readonly label: string; readonly tone: BadgeTone }>>;

export const PERMISSIONS = Object.fromEntries(
  (Object.keys(AGENT_PERMISSION_LABELS) as AgentPermissionMode[]).map((m) => [
    m,
    {
      get label() {
        return t(`permission.${m}`);
      },
      get description() {
        return t(`permission.${m}.description`);
      },
    },
  ]),
) as Readonly<Record<AgentPermissionMode, { readonly label: string; readonly description: string }>>;

export const INVOCATION_MODE_LABEL: Readonly<Record<AgentInvocationMode, string>> = lazyRecord(AGENT_INVOCATION_MODES, (m) => t(`invocation.${m}`));
export const RUN_TRIGGER_LABEL: Readonly<Record<RunTriggerKind, string>> = lazyRecord(RUN_TRIGGER_KINDS, (k) => t(`trigger.${k}`));
export const ACTIVITY_VERB_LABEL: Readonly<Record<AgentActivityVerb, string>> = lazyRecord(Object.keys(AGENT_ACTIVITY_VERB_LABELS) as AgentActivityVerb[], (v) => t(`verb.${v}`));

export const ACTIVITY_NOW_LABEL: Readonly<Record<AgentActivityVerb, string>> = lazyRecord(Object.keys(AGENT_ACTIVITY_VERB_LABELS) as AgentActivityVerb[], (v) => runMessages.t(`now.${v}`));

export function activityVerbText(row: Pick<AgentActivityRow, 'verb' | 'detail'>): string {
  return row.verb === 'allowed' && row.detail?.autonomy ? t('verb.allowedAuto') : ACTIVITY_VERB_LABEL[row.verb];
}

export function activityObject(row: Pick<AgentActivityRow, 'object' | 'objectI18n'>): string | null {
  return row.object === null ? null : serverText(row.objectI18n, row.object);
}

export function activityOutcome(row: Pick<AgentActivityRow, 'outcome' | 'outcomeI18n'>): string | null {
  return row.outcome === null ? null : serverText(row.outcomeI18n, row.outcome);
}

export function workToolLabel(tool: Pick<AgentWorkTool, 'key' | 'label'>): string {
  const family = tool.key === 'tool:skill' ? 'skill' : tool.key.startsWith('tool:') ? null : tool.key;
  return family ? serverMessageText(`activity.tool.${family}`, undefined, tool.label) : tool.label;
}

export const PAYER_RULE_LABEL: Readonly<Record<RunPayerRule, string>> = lazyRecord(Object.keys(RUN_PAYER_RULE_LABELS) as RunPayerRule[], (r) => t(`payer.${r}`));

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return t('tokens.k', { n: formatNumber(n / 1000, { maximumFractionDigits: 1 }) });
  return t('tokens.m', { n: formatNumber(n / 1_000_000, { maximumFractionDigits: 1 }) });
}

export function formatUsage(u: TokenUsage | null): string {
  if (!u) return '';
  const tokens = u.inputTokens + u.outputTokens + (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  const parts = [t('tokens', { tokens: formatTokens(tokens) })];
  if (u.costUsd) parts.push(`≈ $${u.costUsd.toFixed(u.costUsd < 0.1 ? 3 : 2)}`);
  return parts.join(' · ');
}

export function privateRunLabel(view: RunPrivateView): string {
  return view === 'usage' ? t('run.privateUsage') : t('run.privateStatus');
}

export function runTitle(run: { prompt: string; context?: Record<string, unknown> | null; privateView?: RunPrivateView | undefined }, max = 140): string {
  if (run.privateView) return privateRunLabel(run.privateView);
  return preview(runDisplayTitle(run), max);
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

export function formatCost(usd: number, partial = false): string {
  const digits = usd > 0 && usd < 0.1 ? 3 : 2;
  const text = `$${formatNumber(usd, { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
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

export function shortDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '';
  if (ms < 10_000) return t('duration.s', { s: formatNumber(Math.max(ms, 100) / 1000, { maximumFractionDigits: 1 }) });
  if (ms < MIN) return t('duration.s', { s: Math.round(ms / 1000) });
  if (ms < HOUR) {
    const s = Math.round((ms % MIN) / 1000);
    return s ? t('duration.ms', { m: Math.floor(ms / MIN), s }) : t('duration.m', { m: Math.floor(ms / MIN) });
  }
  return t('duration.hm', { h: Math.floor(ms / HOUR), m: Math.round((ms % HOUR) / MIN) });
}

export function runLength(startIso: string, endIso: string | null, now = Date.now()): string {
  const minutes = Math.floor(spanMs(startIso, endIso, now) / MIN);
  if (!Number.isFinite(minutes) || minutes < 1) return '';
  return minutes < 60 ? t('duration.m', { m: minutes }) : t('duration.hm', { h: Math.floor(minutes / 60), m: minutes % 60 });
}

export function spanMs(startIso: string, endIso: string | null, now = Date.now()): number {
  return (endIso ? Date.parse(endIso) : now) - Date.parse(startIso);
}

export function clockTime(iso: string): string {
  return formatTime(iso, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatTotals(u: UsageTotalsLike): string {
  if (!u.turns) return t('noUsage');
  const parts = [t('turns', { count: u.turns }), t('tokens', { tokens: formatTokens(totalTokens(u)) })];
  if (u.costUsd > 0 || !u.costPartial) parts.push(formatCost(u.costUsd, u.costPartial));
  return parts.join(' · ');
}
