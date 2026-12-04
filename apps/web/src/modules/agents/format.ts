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
} from '@hive/contracts';
import { formatDate, formatNumber, formatTime, lazyRecord, serverMessageText, serverText } from '@/shell';
import type { BadgeTone } from '@/ui';
import { agentsMessages } from './messages';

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

/** label (active language) and tone of a run status */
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

/** label and description of a permission mode (the web translation of `AGENT_PERMISSION_LABELS`) */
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

/** web translations of contract labels (`AGENT_INVOCATION_MODE_LABELS`, `RUN_TRIGGER_LABELS`, …) */
export const INVOCATION_MODE_LABEL: Readonly<Record<AgentInvocationMode, string>> = lazyRecord(AGENT_INVOCATION_MODES, (m) => t(`invocation.${m}`));
export const RUN_TRIGGER_LABEL: Readonly<Record<RunTriggerKind, string>> = lazyRecord(RUN_TRIGGER_KINDS, (k) => t(`trigger.${k}`));
export const ACTIVITY_VERB_LABEL: Readonly<Record<AgentActivityVerb, string>> = lazyRecord(Object.keys(AGENT_ACTIVITY_VERB_LABELS) as AgentActivityVerb[], (v) => t(`verb.${v}`));

/** PLQ-490 (D42): the verb of an activity row, "Decided automatically" for a call an autonomy level allowed (PLQ-430) */
export function activityVerbText(row: Pick<AgentActivityRow, 'verb' | 'detail'>): string {
  return row.verb === 'allowed' && row.detail?.autonomy ? t('verb.allowedAuto') : ACTIVITY_VERB_LABEL[row.verb];
}

/** the object of an activity row in the active language (paths, commands and agent text stay as they are) */
export function activityObject(row: Pick<AgentActivityRow, 'object' | 'objectI18n'>): string | null {
  return row.object === null ? null : serverText(row.objectI18n, row.object);
}

/** the outcome of an activity row in the active language */
export function activityOutcome(row: Pick<AgentActivityRow, 'outcome' | 'outcomeI18n'>): string | null {
  return row.outcome === null ? null : serverText(row.outcomeI18n, row.outcome);
}

/** the name of a tool family in a work summary ("Files", "Terminal"); MCP servers keep their own name */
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

/** Short preview of a tool input / output for the transcript. */
/** PLQ-607: what a viewer who is not a participant of a run is told about it */
export function privateRunLabel(view: RunPrivateView): string {
  return view === 'usage' ? t('run.privateUsage') : t('run.privateStatus');
}

/**
 * List title of a run: its `context.runTitle` (e.g. "Mention in #channel: …"), else the prompt;
 * "Private: …" for a run the viewer sees without its content (PLQ-607).
 */
export function runTitle(run: { prompt: string; context?: { runTitle?: unknown } | null; privateView?: RunPrivateView | undefined }, max = 140): string {
  if (run.privateView) return privateRunLabel(run.privateView);
  const title = run.context?.runTitle;
  return preview(typeof title === 'string' && title.trim() ? title : run.prompt, max);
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

/** "$0.042" / "$1.25" (USD, decimal separator of the active language); `partial` = some turns had no cost data */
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

// ---- idea W1: the work block under a chat reply ------------------------------------------------

/** "0.4 s" · "12 s" · "3 min 5 s" · "1 h 2 min" */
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

export function spanMs(startIso: string, endIso: string | null, now = Date.now()): number {
  return (endIso ? Date.parse(endIso) : now) - Date.parse(startIso);
}

/** "14:02:07" */
export function clockTime(iso: string): string {
  return formatTime(iso, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

/** "3 turns · 12.3k tokens · $0.042" (Polish: "3 tury · 12,3 tys. tokenów · $0,042") */
export function formatTotals(u: UsageTotalsLike): string {
  if (!u.turns) return t('noUsage');
  const parts = [t('turns', { count: u.turns }), t('tokens', { tokens: formatTokens(totalTokens(u)) })];
  if (u.costUsd > 0 || !u.costPartial) parts.push(formatCost(u.costUsd, u.costPartial));
  return parts.join(' · ');
}
