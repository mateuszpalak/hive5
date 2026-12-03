import type { Id, IsoDate } from './domain.ts';

/**
 * Idea F3: opt-in router for channel messages without an @mention.
 *
 * Off by default. When a channel admin turns it on, a person's message that mentions nobody may be
 * answered by one agent that is a member of the channel:
 *
 * 1. code picks at most {@link ROUTER_MAX_CANDIDATES} candidates (no model call) from relevance
 *    signals: words of the agent's name / role / description / skills, topics set for the agent in
 *    this channel, and recent participation in the thread;
 * 2. one small call on the cheapest model of the provider scores them (paid by the message author,
 *    like every chat turn, PLQ-414; no account or no limit left → routing is skipped silently);
 * 3. the best candidate at or above {@link ROUTER_SCORE_THRESHOLD} answers. It may still pass
 *    (no reply is posted) when it decides the message is not for it.
 *
 * Every decision is logged (`GET /api/chat/channels/:id/router-log`, channel managers only).
 */
export interface ChannelRouterSettings {
  enabled: boolean;
  /** routed agent turns allowed per channel per rolling hour (mentions do not count) */
  maxPerHour: number;
  /** agentId → topics this agent takes in this channel (explicit relevance signal) */
  topics: Record<Id, string[]>;
}

export const DEFAULT_CHANNEL_ROUTER: ChannelRouterSettings = { enabled: false, maxPerHour: 6, topics: {} };
export const ROUTER_MAX_PER_HOUR_LIMIT = 30;
export const ROUTER_MAX_TOPICS = 12;
export const ROUTER_TOPIC_MAX_LENGTH = 40;
/** the agent answers only when the judge scores it at least this (0..1) */
export const ROUTER_SCORE_THRESHOLD = 0.6;
export const ROUTER_MAX_CANDIDATES = 3;
/** a routed agent that decides the message is not for it answers with exactly this token */
export const ROUTER_PASS_TOKEN = '[PASS]';

/** Normalised router settings of a stored value (null / partial / garbage → defaults). */
export function channelRouterSettings(value: unknown): ChannelRouterSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_CHANNEL_ROUTER, topics: {} };
  const v = value as Record<string, unknown>;
  const max = typeof v['maxPerHour'] === 'number' && Number.isInteger(v['maxPerHour']) ? Math.min(Math.max(v['maxPerHour'], 1), ROUTER_MAX_PER_HOUR_LIMIT) : DEFAULT_CHANNEL_ROUTER.maxPerHour;
  const topics: Record<Id, string[]> = {};
  const raw = v['topics'];
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [agentId, list] of Object.entries(raw as Record<string, unknown>)) {
      const clean = normalizeRouterTopics(Array.isArray(list) ? list : []);
      if (clean.length) topics[agentId] = clean;
    }
  }
  return { enabled: v['enabled'] === true, maxPerHour: max, topics };
}

/** Trimmed, de-duplicated (case-insensitive), bounded topic list. */
export function normalizeRouterTopics(list: unknown[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string') continue;
    const t = item.replace(/\s+/g, ' ').trim().slice(0, ROUTER_TOPIC_MAX_LENGTH);
    const key = t.toLocaleLowerCase('pl');
    if (!t || seen.has(key)) continue;
    seen.add(key);
    out.push(t);
    if (out.length >= ROUTER_MAX_TOPICS) break;
  }
  return out;
}

/** Why a candidate was picked by code (shown in the decision log). */
export type RouterSignal = 'topic' | 'keyword' | 'thread';

export const ROUTER_SIGNAL_LABELS: Record<RouterSignal, string> = {
  topic: 'agent topic in the channel',
  keyword: 'matches a role or skill',
  thread: 'wrote in this conversation recently',
};

export interface RouterCandidate {
  agentId: Id;
  /** cheap relevance from code (higher = more signals) */
  relevance: number;
  signals: RouterSignal[];
  /** what matched (topic or word), for the log */
  matched: string[];
  /** 0..1 from the judge (absent when the judge did not run) */
  score?: number;
  reason?: string;
}

export type RouterOutcome = 'invoked' | 'passed' | 'below_threshold' | 'no_candidates' | 'rate_limited' | 'payer_skipped' | 'judge_failed' | 'agent_failed';

export const ROUTER_OUTCOME_LABELS: Record<RouterOutcome, string> = {
  invoked: 'replied',
  passed: 'passed',
  below_threshold: 'nobody matched',
  no_candidates: 'no candidates',
  rate_limited: 'hourly limit',
  payer_skipped: 'author without an account or limit',
  judge_failed: 'judging failed',
  agent_failed: 'the agent did not reply',
};

export interface RouterDecision {
  id: Id;
  channelId: Id;
  messageId: Id;
  /** the person who wrote the message (and pays for the scoring and the turn) */
  authorId: Id;
  outcome: RouterOutcome;
  agentId: Id | null;
  score: number | null;
  reason: string | null;
  candidates: RouterCandidate[];
  createdAt: IsoDate;
}

/** `metadata.routed` of an agent reply started by the router (shown as "replying because: …"). */
export interface MessageRouting {
  score: number;
  reason: string;
  decisionId: Id;
}

export function messageRouting(metadata: Record<string, unknown> | null | undefined): MessageRouting | null {
  const r = metadata?.['routed'];
  if (!r || typeof r !== 'object' || Array.isArray(r)) return null;
  const v = r as Record<string, unknown>;
  if (typeof v['reason'] !== 'string' || typeof v['score'] !== 'number' || typeof v['decisionId'] !== 'string') return null;
  return { score: v['score'], reason: v['reason'], decisionId: v['decisionId'] };
}

/** Is the routed agent's whole reply a pass? (the token, optionally with punctuation / code ticks) */
export function isRouterPass(text: string): boolean {
  return /^[\s`*_]*\[PASS\][\s`*_.!]*$/i.test(text);
}

/** While streaming: could this text still turn into a pass? (then it is not shown yet) */
export function mayBecomeRouterPass(text: string): boolean {
  const t = text.replace(/^[\s`*_]+/, '').toUpperCase();
  return ROUTER_PASS_TOKEN.startsWith(t) || isRouterPass(text);
}

// ---- the one small model call (implemented by the agents module) ------------------------------

export interface QuickJudgeInput {
  orgId: Id;
  /** whose provider account pays (the message author) */
  payerUserId: Id;
  provider?: string;
  system: string;
  prompt: string;
  signal?: AbortSignal;
  /**
   * PLQ-528: `cheapest` (default, the router's scoring) or `default`, the provider's default model
   * for a larger structured answer (a workflow draft)
   */
  model?: 'cheapest' | 'default';
  /** abandon the call after this many ms (default 45 s, capped at 5 min) */
  timeoutMs?: number;
}

/**
 * PLQ-571 (D60 f2): the call runs on an online device the payer owns. `no_device`: they have none
 * online; `device_outdated`: their online devices run a Hive5 app without judge jobs.
 */
export type QuickJudgeResult =
  { ok: true; text: string; model: string | null } | { ok: false; reason: 'no_account' | 'limit' | 'unavailable' | 'error' | 'no_device' | 'device_outdated'; error?: string };
