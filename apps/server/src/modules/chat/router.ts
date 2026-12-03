import {
  canInvokeAgent,
  channelRouterSettings,
  ROUTER_MAX_CANDIDATES,
  ROUTER_PASS_TOKEN,
  ROUTER_SCORE_THRESHOLD,
  type Agent,
  type Id,
  type Message,
  type MessageRouting,
  type RouterCandidate,
  type RouterDecision,
  type RouterOutcome,
  type RouterSignal,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { Chat } from './service.ts';
import type { ChannelRow } from './types.ts';
import { stripMentionMarkup } from './mentions.ts';

/**
 * Idea F3: opt-in router for channel messages without an @mention (see `ChannelRouterSettings`).
 * Code picks the candidates (no model call), one small model call scores them, the best one above
 * the threshold answers and may still pass. Every decision lands in `chat_router_decisions`.
 */

// ---- candidates (pure, no model) ---------------------------------------------------------------

const STOPWORDS = new Set(
  (
    'oraz albo jest są było była będzie może można przez przy jako jaki jaka jakie który która które tego temu tych tylko także także więc żeby kiedy gdzie teraz jeszcze bardzo trzeba chcę chce mamy macie mają proszę dzięki dziękuję cześć hej witam ' +
    'that this with from have what when where which there their about would could should will your just like then them they been into also some more than only very please thanks hello'
  ).split(' '),
);

/** Words of a text that can carry meaning (≥ 4 letters, no stopwords), lower case. */
export function routerWords(text: string): string[] {
  return (
    stripMentionMarkup(text)
      .toLocaleLowerCase('pl')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).filter((w) => w.length >= 4 && !STOPWORDS.has(w));
}

/** Rough stem for Polish inflection: "testy", "testów", "testami" share the first 5 letters. */
function stem(word: string): string {
  return word.slice(0, 5);
}

export interface CandidateAgent {
  id: Id;
  name: string;
  slug: string;
  role: string;
  description: string;
  skills: string[];
}

export function pickCandidates(input: {
  body: string;
  agents: CandidateAgent[];
  topics: Record<Id, string[]>;
  /** agents that wrote in this thread / the recent channel conversation */
  recentAgentIds: Set<Id>;
  max?: number;
}): RouterCandidate[] {
  const words = routerWords(input.body);
  const stems = new Set(words.map(stem));
  const lowerBody = stripMentionMarkup(input.body).toLocaleLowerCase('pl');
  const out: RouterCandidate[] = [];
  for (const agent of input.agents) {
    const signals = new Set<RouterSignal>();
    const matched: string[] = [];
    let relevance = 0;
    for (const topic of input.topics[agent.id] ?? []) {
      const topicWords = routerWords(topic);
      const hit = topicWords.length ? topicWords.every((w) => stems.has(stem(w))) : lowerBody.includes(topic.toLocaleLowerCase('pl'));
      if (hit) {
        signals.add('topic');
        matched.push(topic);
        relevance += 3;
      }
    }
    // the agent's name said without @ ("can Tester…") is a strong keyword
    const name = agent.name.toLocaleLowerCase('pl');
    if (name.length >= 3 && new RegExp(`(^|[^\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\p{L}\\p{N}]|$)`, 'u').test(lowerBody)) {
      signals.add('keyword');
      matched.push(agent.name);
      relevance += 3;
    }
    const profile = new Set(routerWords([agent.slug.replace(/[-_]/g, ' '), agent.role, agent.description, agent.skills.join(' ').replace(/[-_]/g, ' ')].join(' ')).map(stem));
    let keywordHits = 0;
    for (const w of new Set(words)) {
      if (keywordHits >= 3) break;
      if (profile.has(stem(w))) {
        keywordHits += 1;
        matched.push(w);
      }
    }
    if (keywordHits) {
      signals.add('keyword');
      relevance += keywordHits;
    }
    if (input.recentAgentIds.has(agent.id)) {
      signals.add('thread');
      relevance += 2;
    }
    if (relevance > 0) out.push({ agentId: agent.id, relevance, signals: [...signals], matched: [...new Set(matched)].slice(0, 6) });
  }
  return out.sort((a, b) => b.relevance - a.relevance).slice(0, input.max ?? ROUTER_MAX_CANDIDATES);
}

// ---- the judge (one small model call) ---------------------------------------------------------

export const JUDGE_SYSTEM = [
  'You are the message router in the Hive5 team chat. You do not answer the message.',
  'You only judge whether the person is writing to one of the listed agents, that is whether that agent should answer although nobody mentioned it.',
  'A high score only when the message is a request or a question within the agent scope. People talking to each other, thanks and small talk: a low score for everyone.',
  'Return only JSON without comments: {"scores":[{"id":"a1","score":0.0,"reason":"..."}]}.',
  'score: a number 0..1. reason: in the language of the message, at most 12 words, why this agent (or why not).',
].join('\n');

export function buildJudgePrompt(input: {
  channelName: string;
  context: { author: string; body: string }[];
  message: { author: string; body: string };
  candidates: { key: string; agent: CandidateAgent; topics: string[] }[];
}): string {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  return [
    `Channel #${input.channelName}.`,
    '',
    'Agents (candidates):',
    ...input.candidates.map(
      (c) =>
        `- ${c.key}: ${c.agent.name}${c.agent.role ? ` (${clip(c.agent.role, 80)})` : ''}${c.agent.description ? `: ${clip(c.agent.description, 200)}` : ''}${c.agent.skills.length ? `; skills: ${c.agent.skills.slice(0, 8).join(', ')}` : ''}${c.topics.length ? `; topics in this channel: ${c.topics.join(', ')}` : ''}`,
    ),
    '',
    ...(input.context.length ? ['Earlier in the conversation:', ...input.context.map((m) => `${m.author}: ${clip(stripMentionMarkup(m.body).replace(/\s+/g, ' '), 200)}`), ''] : []),
    'Message to judge:',
    `${input.message.author}: ${clip(stripMentionMarkup(input.message.body), 1500)}`,
  ].join('\n');
}

/** Scores by candidate key from the judge's text; tolerant of code fences and prose around the JSON. */
export function parseJudgeScores(text: string, keys: string[]): Map<string, { score: number; reason: string }> {
  const out = new Map<string, { score: number; reason: string }>();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return out;
  }
  const list = (parsed as { scores?: unknown })?.scores;
  if (!Array.isArray(list)) return out;
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const { id, score, reason } = item as Record<string, unknown>;
    if (typeof id !== 'string' || !keys.includes(id)) continue;
    const n = typeof score === 'number' ? score : typeof score === 'string' ? Number(score) : NaN;
    if (!Number.isFinite(n)) continue;
    out.set(id, { score: Math.min(Math.max(n, 0), 1), reason: typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim().slice(0, 160) : '' });
  }
  return out;
}

/** Extra prompt lines for a routed turn: why the agent was picked and how to pass. */
export function routedPromptNote(reason: string): string {
  return [
    `Nobody mentioned you. The channel router decided this message may be for you (${reason || 'it fits your scope'}).`,
    `If it is not for you or you have nothing valuable to add, answer exactly ${ROUTER_PASS_TOKEN} and nothing else: then nothing is posted.`,
  ].join('\n');
}

// ---- the router -------------------------------------------------------------------------------

/** routed turns that count towards the hourly cap (the agent really ran) */
const COUNTED: RouterOutcome[] = ['invoked', 'passed', 'agent_failed'];

export interface RoutePick {
  agentId: Id;
  routing: MessageRouting;
}

/**
 * Should the router look at this message at all? (cheap checks, no queries). `words: false` skips the
 * "has meaningful words" check: a short "Hey" may still open a burst that is routed as a whole.
 */
export function routable(message: Message, channel: Pick<ChannelRow, 'kind' | 'archivedAt'>, opts: { words?: boolean } = {}): boolean {
  if (message.author.kind !== 'user' || message.deletedAt) return false;
  if (channel.kind !== 'public' && channel.kind !== 'private') return false;
  if (channel.archivedAt) return false;
  // any mention (a person or an agent) means the message is addressed: no guessing
  if (message.mentions.length > 0) return false;
  if (message.metadata['choiceAnswer'] || message.metadata['kind']) return false;
  const text = stripMentionMarkup(message.body).trim();
  if (!text || /^!/.test(text)) return false;
  return opts.words === false || routerWords(text).length > 0;
}

/** why the author's scoring call did not run (`payer_skipped`, shown in the router log) */
const PAYER_SKIPPED = {
  no_account: 'The author has no connected account',
  limit: 'The author limit is used up',
  no_device: 'None of the author devices is online',
  device_outdated: 'The author device runs an older Hive5 app',
} as const;

export class ChannelRouter {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  /**
   * The agent that should answer this unaddressed message, or a burst of them from one person in
   * one place (idea F4: one decision, logged against the last message), or null.
   */
  async route(burst: Message | Message[]): Promise<RoutePick | null> {
    const all = Array.isArray(burst) ? burst : [burst];
    const message = all.at(-1);
    if (!message) return null;
    const channel = await this.#chat.getChannelRow(message.channelId);
    if (!channel || !routable(message, channel, { words: false })) return null;
    const ids = new Set(all.map((m) => m.id));
    const body = all.map((m) => m.body).join('\n');
    if (!routerWords(body).length) return null;
    const settings = channelRouterSettings(channel.agentRouter);
    if (!settings.enabled) return null;
    const authorId = message.author.id!;
    const agents = this.#ctx.services.optional('agents');
    if (!agents) return null;

    const log = (outcome: RouterOutcome, extra: { agentId?: Id | null; score?: number | null; reason?: string | null; candidates?: RouterCandidate[] } = {}) =>
      this.#log(channel, message, authorId, outcome, extra);

    if ((await this.#routedLastHour(channel.id)) >= settings.maxPerHour) {
      await log('rate_limited', { reason: `Limit of ${settings.maxPerHour} replies without an @mention per hour` });
      return null;
    }

    const memberRows = await this.#chat.db<{ memberId: Id }[]>`
      SELECT member_id FROM chat_channel_members WHERE channel_id = ${channel.id} AND member_kind = 'agent'`;
    if (!memberRows.length) return null;
    const authorIsMember = Boolean(await this.#chat.getMember(channel.id, 'user', authorId));
    const pool: Agent[] = [];
    for (const { memberId } of memberRows) {
      const agent = await agents.getAgent(memberId).catch(() => null);
      if (!agent || agent.orgId !== channel.orgId) continue;
      // "who can call me" and `!off` hold for routed turns too
      if (
        !canInvokeAgent({
          policy: agent.invocationPolicy ?? null,
          ownerId: agent.ownerId ?? agent.authorId ?? null,
          callerId: authorId,
          callerIsChannelMember: authorIsMember,
          disabled: Boolean(agent.disabledAt),
        })
      )
        continue;
      pool.push(agent);
    }
    if (!pool.length) return null;

    const history = (await this.#chat.recentContext(channel.id, message.threadId, 8 + ids.size)).filter((m) => !ids.has(m.id));
    const recentAgentIds = new Set(history.filter((m) => m.author.kind === 'agent' && m.author.id).map((m) => m.author.id!));
    const candidates = pickCandidates({ body, agents: pool, topics: settings.topics, recentAgentIds });
    if (!candidates.length) {
      await log('no_candidates');
      return null;
    }

    const byId = new Map(pool.map((a) => [a.id, a]));
    const keyed = candidates.map((c, i) => ({ key: `a${i + 1}`, candidate: c, agent: byId.get(c.agentId)! }));
    const nameOf = await this.#chat.nameResolver(channel.orgId, [...history.slice(-4).map((m) => m.author), message.author]);
    const prompt = buildJudgePrompt({
      channelName: channel.name,
      context: history.slice(-4).map((m) => ({ author: nameOf(m.author), body: m.body })),
      message: { author: nameOf(message.author), body },
      candidates: keyed.map((k) => ({ key: k.key, agent: k.agent, topics: settings.topics[k.agent.id] ?? [] })),
    });
    if (!agents.quickJudge) {
      await log('judge_failed', { reason: 'Judging is not available on this server', candidates });
      return null;
    }
    // PLQ-414: the message author pays for the scoring; nobody else's account is used
    const provider = keyed[0]!.agent.provider || 'claude';
    const judged = await agents
      .quickJudge({ orgId: channel.orgId, payerUserId: authorId, provider, system: JUDGE_SYSTEM, prompt })
      .catch((err: Error) => ({ ok: false as const, reason: 'error' as const, error: err.message }));
    if (!judged.ok) {
      // PLQ-571 (D60 f2): the scoring runs on the author's own device; none online = no answer
      if (judged.reason === 'no_account' || judged.reason === 'limit' || judged.reason === 'no_device' || judged.reason === 'device_outdated')
        await log('payer_skipped', { reason: PAYER_SKIPPED[judged.reason], candidates });
      else await log('judge_failed', { reason: judged.error ?? 'Judging failed', candidates });
      return null;
    }
    const scores = parseJudgeScores(
      judged.text,
      keyed.map((k) => k.key),
    );
    if (!scores.size) {
      await log('judge_failed', { reason: 'Unreadable judge answer', candidates });
      return null;
    }
    for (const k of keyed) {
      const s = scores.get(k.key);
      if (s) Object.assign(k.candidate, { score: s.score, reason: s.reason });
    }
    const best = keyed.filter((k) => typeof k.candidate.score === 'number').sort((a, b) => b.candidate.score! - a.candidate.score! || b.candidate.relevance - a.candidate.relevance)[0];
    if (!best || best.candidate.score! < ROUTER_SCORE_THRESHOLD) {
      await log('below_threshold', { agentId: best?.agent.id ?? null, score: best?.candidate.score ?? null, reason: best?.candidate.reason ?? null, candidates });
      return null;
    }
    const reason = best.candidate.reason || 'it fits the agent scope';
    const decisionId = await log('invoked', { agentId: best.agent.id, score: best.candidate.score!, reason, candidates });
    return { agentId: best.agent.id, routing: { score: best.candidate.score!, reason, decisionId } };
  }

  /** The routed turn ended without a reply: the agent passed, or the run did not start. */
  async settle(decisionId: Id, outcome: 'passed' | 'agent_failed', reason?: string): Promise<void> {
    await this.#chat.db`UPDATE chat_router_decisions SET outcome = ${outcome}, reason = coalesce(${reason ?? null}, reason) WHERE id = ${decisionId}`.catch((err: unknown) =>
      this.#ctx.log.warn({ err, decisionId }, 'router decision update failed'),
    );
  }

  /** Last decisions of a channel (managers only, checked by the route). */
  async decisions(channelId: Id, limit = 50): Promise<RouterDecision[]> {
    return this.#chat.db<RouterDecision[]>`
      SELECT id, channel_id, message_id, author_id, outcome, agent_id, score, reason, candidates, created_at
      FROM chat_router_decisions WHERE channel_id = ${channelId} ORDER BY created_at DESC LIMIT ${limit}`;
  }

  async #routedLastHour(channelId: Id): Promise<number> {
    const [row] = await this.#chat.db<{ n: number }[]>`
      SELECT count(*)::int AS n FROM chat_router_decisions
      WHERE channel_id = ${channelId} AND outcome = ANY(${COUNTED}::text[]) AND created_at > now() - interval '1 hour'`;
    return row?.n ?? 0;
  }

  async #log(
    channel: ChannelRow,
    message: Message,
    authorId: Id,
    outcome: RouterOutcome,
    extra: { agentId?: Id | null; score?: number | null; reason?: string | null; candidates?: RouterCandidate[] },
  ): Promise<Id> {
    const [row] = await this.#chat.db<{ id: Id }[]>`
      INSERT INTO chat_router_decisions (org_id, channel_id, message_id, author_id, outcome, agent_id, score, reason, candidates)
      VALUES (${channel.orgId}, ${channel.id}, ${message.id}, ${authorId}, ${outcome}, ${extra.agentId ?? null}, ${extra.score ?? null}, ${extra.reason ?? null}, ${this.#chat.db.json((extra.candidates ?? []) as never)})
      RETURNING id`;
    this.#ctx.log.info({ channelId: channel.id, messageId: message.id, outcome, agentId: extra.agentId ?? null, score: extra.score ?? null }, 'chat router decision');
    return row!.id;
  }
}
