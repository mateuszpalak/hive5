import {
  channelRouterSettings,
  isRouterPass,
  mayBecomeRouterPass,
  payerBlockReason,
  type AgentRunEvent,
  type AgentRunHandle,
  type Id,
  type LimitPauseReason,
  type Message,
  type MessageRouting,
  type PayerBlockReason,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { systemI18n, type Chat, type ChatMessage } from './service.ts';
import { renderServerMessage, sm } from '../../sdk.ts';
import { renderTranscript } from './transcript.ts';
import { MENTION_RE, stripMentionMarkup } from './mentions.ts';
import { isDirectKind } from './conversations.ts';
import { routable, routedPromptNote, type ChannelRouter } from './router.ts';

/** Provider-session key of a chat conversation: one per DM tab (`main` = the main tab). */
export function chatConversationKey(channelId: Id, conversationId: Id | null): string {
  return `chat:${channelId}:${conversationId ?? 'main'}`;
}

/** `!stop` / `!reset` / `!off` / `!on` addressed to an agent (executed by the agents module, PLAN §15.1 p.3d). */
export function isOwnerCommand(body: string): boolean {
  const text = body
    .replace(MENTION_RE, ' ')
    .replace(/(^|\s)@[\p{L}\p{N}][\p{L}\p{N}._-]*/gu, ' ')
    .trim();
  return /^!(stop|reset|off|on)[.!]?$/i.test(text);
}

/**
 * A private conversation (DM, group DM) is defined by its members (`dm_key`), so an agent
 * mentioned there that is not a member answers that one turn as a guest instead of joining;
 * otherwise a 1:1 with agent A would silently become a 3-way conversation under the 1:1's key
 * and "Send a message" to A would keep landing in it. Channels keep the join-on-mention rule.
 */
export function answersAsGuest(channelKind: string, isMember: boolean): boolean {
  return isDirectKind(channelKind) && !isMember;
}

/** The agent a person's reply to a choice card is addressed to. */
export function choiceAnswerAgent(message: Pick<Message, 'author' | 'metadata'>): Id | null {
  if (message.author.kind !== 'user') return null;
  const ref = message.metadata['choiceAnswer'];
  if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return null;
  const agentId = (ref as Record<string, unknown>)['agentId'];
  return typeof agentId === 'string' ? agentId : null;
}

/**
 * Hard ceiling of agent → agent mentions started from one human message. The chain's autonomy brake
 * (F12, agents module `checkChain`: N runs or X % of the payer's 5-hour window, then a card asks the
 * person) stops chains long before this; it only guards against a brake that is unavailable.
 */
export const MAX_AGENT_DEPTH = 24;

/**
 * F12: the chain a message belongs to: the human message it started from. A person's message
 * starts a new chain; an agent reply carries its chain in `metadata.chainId` (null: from before).
 */
export function chainIdOf(message: Pick<Message, 'id' | 'author' | 'metadata'>): Id | null {
  if (message.author.kind === 'user') return message.id;
  const chainId = message.metadata['chainId'];
  return typeof chainId === 'string' && chainId ? chainId : null;
}
const STREAM_THROTTLE_MS = 120;

/**
 * Accumulates the visible text of an agent run from its event stream.
 * `text_delta` events are appended; a full `message` event is used only when no deltas arrived
 * for that assistant message (providers that do not stream).
 */
export class ReplyAccumulator {
  #parts: string[] = [];
  #segment = '';
  /** the current assistant message was already committed from deltas (tool_use came first) */
  #committed = false;

  push(event: AgentRunEvent): boolean {
    if (event.type === 'text_delta') {
      this.#segment += event.text;
      return true;
    }
    if (event.type === 'message') {
      const text = this.#segment || (this.#committed ? '' : event.text);
      this.#segment = '';
      this.#committed = false;
      if (text.trim()) this.#parts.push(text.trim());
      return true;
    }
    if (event.type === 'tool_use' && this.#segment.trim()) {
      this.#parts.push(this.#segment.trim());
      this.#segment = '';
      this.#committed = true;
    }
    return false;
  }

  get text(): string {
    return [...this.#parts, this.#segment.trim()].filter(Boolean).join('\n\n');
  }
}

export function buildAgentPrompt(input: {
  agentName: string;
  where: string;
  transcript: string;
  trigger: { authorName: string; body: string };
  /** idea F4: earlier messages of the same burst (oldest first): the turn answers them all at once */
  earlier?: string[];
  inThread: boolean;
  /** markdown about the trigger's attachments (inlined text files, other file names) */
  attachments?: string;
  /** mentioned in a private conversation it is not part of: answers this one message only */
  guest?: boolean;
  /** idea F3: picked by the channel router (no @mention): why, and that it may pass */
  routedReason?: string;
}): string {
  const burst = [...(input.earlier ?? []), input.trigger.body].map((b) => stripMentionMarkup(b) || '(message without text, only attachments)');
  const many = burst.length > 1;
  const where = input.inThread ? ' (in a thread)' : '';
  return [
    `You are the agent "${input.agentName}" in the Hive5 team chat (${input.where}).`,
    ...(input.guest
      ? [
          many
            ? 'You were invited to this private conversation by a mention as a guest: you answer only these messages and do not become a participant of the conversation.'
            : 'You were invited to this private conversation by a mention as a guest: you answer only this one message and do not become a participant of the conversation.',
        ]
      : []),
    'Below are the latest messages of the conversation (oldest first):',
    '',
    '<transcript>',
    input.transcript,
    '</transcript>',
    '',
    ...(many
      ? [`${input.trigger.authorName} sent several messages one after another${where}. Answer them together, in one reply:`, '', ...burst.map((b, i) => `${i + 1}. ${b.replace(/\n/g, '\n   ')}`)]
      : [`Answer the latest message from ${input.trigger.authorName}${where}:`, '', burst[0]!]),
    '',
    ...(input.attachments ? [input.attachments, ''] : []),
    ...(input.routedReason !== undefined ? [routedPromptNote(input.routedReason), ''] : []),
    'Your reply will be posted in the chat as a markdown message. Write concisely, in the language of the person you talk to.',
  ].join('\n');
}

/** Reply text of a chat turn that could not run on the caller's account (PLQ-414). */
export function payerBlockedText(reason: PayerBlockReason, callerName: string): string {
  // D60 (PLQ-573): agents run only on the devices of the person who called them
  if (reason === 'no_runner') return `I did not reply: no device of ${callerName} could run me, and I run only on the devices of the person who called me.`;
  return reason === 'no_account'
    ? `I did not reply: ${callerName} has no connected Claude account, and I reply on the limit of the person who called me.`
    : `I did not reply: the Claude limit of ${callerName} is used up, and I reply on the limit of the person who called me.`;
}

/** Title of a chat-started run for lists: the person's message, not the wrapper prompt. */
export function chatRunTitle(channel: { kind: string; name: string }, body: string, routed = false): string {
  const text = stripMentionMarkup(body).replace(/\s+/g, ' ').trim();
  const where = channel.kind === 'public' || channel.kind === 'private' ? (routed ? `No mention in #${channel.name}` : `Mention in #${channel.name}`) : 'Direct message';
  const short = text.length > 160 ? `${text.slice(0, 159)}…` : text;
  return short ? `${where}: ${short}` : `${where} (attachments)`;
}

// ---- idea F4: one turn for a burst of messages, steering a turn in progress ---------------------

/** quiet time after a person's last message before the agent answers the burst (HIVE_CHAT_BATCH_MS) */
export const DEFAULT_BATCH_MS = 2000;
/** a message ending with "?" usually closes the thought: wait only this long after it */
const QUESTION_BATCH_MS = 600;
/** a person who keeps writing never delays the answer by more than this many windows */
const MAX_BATCH_WINDOWS = 4;

/**
 * How long the agent waits after this message for the rest of the burst: the full window, a short
 * one after a question, never past `MAX_BATCH_WINDOWS` windows from the first message.
 */
export function batchDelay(body: string, sinceFirstMs: number, windowMs: number): number {
  if (windowMs <= 0) return 0;
  const text = stripMentionMarkup(body).trim();
  const wait = text.endsWith('?') ? Math.min(QUESTION_BATCH_MS, windowMs) : windowMs;
  return Math.max(0, Math.min(wait, windowMs * MAX_BATCH_WINDOWS - sinceFirstMs));
}

/** The window: `HIVE_CHAT_BATCH_MS` (`ctx.config.modules.chatBatchMs`, 0 = off), else the default (off in tests). */
export function batchWindow(configured: number | null, isTest: boolean): number {
  return configured ?? (isTest ? 0 : DEFAULT_BATCH_MS);
}

/** One conversation of one person with one agent: DM tab / channel / thread (the payer is part of it). */
export function turnKey(agentId: Id, m: Pick<Message, 'channelId' | 'threadId' | 'conversationId'>, actingUserId: Id): string {
  return `${agentId}|${m.channelId}|${m.threadId ?? '-'}|${m.conversationId ?? 'main'}|${actingUserId}`;
}

/** One person in one place (channel / thread / tab): routing bursts and routed turns (idea F3). */
export function placeKey(m: Pick<Message, 'channelId' | 'threadId' | 'conversationId'>, actingUserId: Id): string {
  return `${m.channelId}|${m.threadId ?? '-'}|${m.conversationId ?? 'main'}|${actingUserId}`;
}

/** What a running agent gets when the person writes again mid-turn. */
export function steerText(authorName: string, body: string): string {
  return [
    `${authorName} added in the chat while you are working on the reply:`,
    '',
    stripMentionMarkup(body),
    '',
    'Take it into account in the current reply and briefly mention that you see it.',
  ].join('\n');
}

/**
 * Marker on a person's message that did not start a turn of its own (`metadata.agentSteer`):
 * `steered`: delivered to the reply in progress; `queued`: that run could not take it (SDK
 * fallback, not started yet, attachments), so the next turn answers it. `null` = cleared.
 */
export interface AgentSteerMark {
  agentId: Id;
  replyId: Id;
  state: 'steered' | 'queued';
}

interface ActiveRun {
  handle: AgentRunHandle | null;
  messageId: Id;
  channelId: Id;
  cancelled: boolean;
  /** the reply streamed so far (F7: kept when the run pauses near the limit) */
  acc?: ReplyAccumulator;
}

/** messages of one person waiting out the window before the agent answers them together */
interface Batch {
  key: string;
  agentId: Id;
  actingUserId: Id;
  messages: Message[];
  firstAt: number;
  timer: NodeJS.Timeout | null;
}

/** idea F3: unaddressed messages of one person in one place, waiting for one routing decision */
interface RouteBatch {
  place: string;
  actingUserId: Id;
  messages: Message[];
  firstAt: number;
  timer: NodeJS.Timeout | null;
}

/** the turn in progress of one person's conversation with an agent */
interface Turn {
  replyId: Id | null;
  runId: Id | null;
  cancelled: boolean;
  /** messages that arrived meanwhile and could not be steered in */
  queued: Message[];
  /** messages steered into this turn (their `agentSteer` points at its reply) */
  steered: Id[];
  /** the reply was removed (a routed pass, a choice card as the whole answer…) */
  replyGone: boolean;
  /** steers in flight, in order */
  chain: Promise<void>;
}

/**
 * Runs agent turns for chat messages: an @mention of an agent or a 1:1 DM with an agent starts a
 * run (via the agents service) and the reply is streamed into a placeholder message.
 */
export class AgentRunner {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;
  readonly #active = new Map<Id, ActiveRun>();
  /** replies whose run ended and that this process is finalizing right now (not orphans) */
  readonly #finishing = new Set<Id>();
  readonly #batches = new Map<string, Batch>();
  readonly #turns = new Map<string, Turn>();
  readonly #batchMs: number;
  #closed = false;
  /** idea F3: the channel router, its bursts of unaddressed messages and routed turns in progress */
  readonly #router: ChannelRouter | null;
  readonly #routeBatches = new Map<string, RouteBatch>();
  readonly #routedTurns = new Map<string, Id>();

  constructor(ctx: ModuleContext, chat: Chat, options: { batchMs?: number; router?: ChannelRouter | null } = {}) {
    this.#ctx = ctx;
    this.#chat = chat;
    this.#batchMs = options.batchMs ?? batchWindow(ctx.config.modules.chatBatchMs, ctx.config.env === 'test');
    this.#router = options.router ?? null;
  }

  /** Which agents should answer this message? */
  async targetsFor(message: Message): Promise<{ agentIds: Id[]; actingUserId: Id | null; depth: number }> {
    const none = { agentIds: [], actingUserId: null, depth: 0 };
    if (message.deletedAt || message.metadata['streaming'] === true) return none;
    let actingUserId: Id | null = null;
    let depth = 0;
    if (message.author.kind === 'user') actingUserId = message.author.id;
    else if (message.author.kind === 'agent') {
      const acting = message.metadata['actingUserId'];
      depth = typeof message.metadata['agentDepth'] === 'number' ? message.metadata['agentDepth'] : MAX_AGENT_DEPTH;
      if (typeof acting !== 'string' || depth >= MAX_AGENT_DEPTH) return none;
      actingUserId = acting;
    } else return none;

    const channel = await this.#chat.getChannelRow(message.channelId);
    if (!channel || channel.archivedAt) return none;
    const self = message.author.kind === 'agent' ? message.author.id : null;
    const ids = new Set<Id>(message.mentions.filter((m) => m.kind === 'agent' && m.id !== self).map((m) => m.id));
    // the answer to a choice card is addressed to the agent that asked (`metadata.choiceAnswer`
    // is set only by POST /messages/:id/choice, never by the client)
    const answered = choiceAnswerAgent(message);
    if (answered && answered !== self) ids.add(answered);
    if (channel.kind === 'dm' && message.author.kind === 'user') {
      const rows = await this.#chat.db<{ memberId: Id }[]>`
        SELECT member_id FROM chat_channel_members WHERE channel_id = ${channel.id} AND member_kind = 'agent'`;
      for (const r of rows) ids.add(r.memberId);
    }
    return { agentIds: [...ids], actingUserId, depth };
  }

  async handleMessage(message: Message): Promise<void> {
    // PLQ-432: a decision card waits for a person; it never starts, joins or routes an agent turn
    if (typeof message.metadata['decisionId'] === 'string') return;
    const { agentIds, actingUserId, depth } = await this.targetsFor(message);
    // in a channel "and also…" without a new @mention joins the burst the same person just
    // addressed to an agent there (in a private conversation members get every message anyway,
    // and a guest answers only what mentions it)
    if (this.#batches.size && message.author.kind === 'user' && !message.deletedAt && message.metadata['streaming'] !== true) {
      const author = message.author.id;
      const joins = [...this.#batches.values()].filter((b) => !agentIds.includes(b.agentId) && b.key === turnKey(b.agentId, message, author));
      if (joins.length) {
        const channel = await this.#chat.getChannelRow(message.channelId);
        if (channel && !isDirectKind(channel.kind)) for (const b of joins) this.#addToBatch(b, message);
      }
    }
    if (!actingUserId) return;
    if (agentIds.length === 0) {
      // idea F3: nobody was addressed: the channel's opt-in router may pick one agent
      if (message.author.kind === 'user' && depth === 0 && this.#router) await this.#unaddressed(message, actingUserId);
      return;
    }
    // F12: agents calling each other without a human message in between: the chain's autonomy brake
    // (human messages, batched bursts and routed turns start a chain; they are never braked)
    if (message.author.kind === 'agent' && !(await this.#chainAllows(message, actingUserId, agentIds))) return;
    await Promise.all(agentIds.map((agentId) => this.#dispatch(agentId, message, actingUserId, depth)));
  }

  /** F12: "Continue (+N)" on a braked chain; start the runs it stopped at (still addressed by the message). */
  async continueChain(message: Message, agentIds: Id[]): Promise<void> {
    const { agentIds: targets, actingUserId, depth } = await this.targetsFor(message);
    if (!actingUserId) return;
    const ids = agentIds.filter((id) => targets.includes(id));
    await Promise.all(ids.map((agentId) => this.runTurn(agentId, message, actingUserId, depth)));
  }

  async #chainAllows(message: Message, payerId: Id, agentIds: Id[]): Promise<boolean> {
    const chainId = chainIdOf(message);
    const agents = this.#ctx.services.optional('agents');
    if (!chainId || !agents?.checkChain) return true;
    const channel = await this.#chat.getChannelRow(message.channelId);
    if (!channel) return false;
    try {
      const verdict = await agents.checkChain({ orgId: channel.orgId, channelId: channel.id, chainId, payerId, triggerMessageId: message.id, agentIds });
      return verdict.allowed;
    } catch (err) {
      // the brake is a safeguard, not a gate: when it cannot answer, MAX_AGENT_DEPTH still bounds the chain
      this.#ctx.log.warn({ err, messageId: message.id }, 'agent chain brake unavailable');
      return true;
    }
  }

  /**
   * Idea F3 + F4: an unaddressed message goes into the person's routed turn in progress in that
   * place (steered or queued, never into another person's turn), else into a burst that the router
   * decides once (one decision, one turn) when the person pauses.
   */
  async #unaddressed(message: Message, actingUserId: Id): Promise<void> {
    // it already joined a burst the person addressed to an agent here
    if ([...this.#batches.values()].some((b) => b.messages.some((m) => m.id === message.id))) return;
    const place = placeKey(message, actingUserId);
    const routedAgent = this.#routedTurns.get(place);
    if (routedAgent) {
      await this.#dispatch(routedAgent, message, actingUserId, 0);
      return;
    }
    const channel = await this.#chat.getChannelRow(message.channelId);
    if (!channel || !routable(message, channel, { words: false }) || !channelRouterSettings(channel.agentRouter).enabled) return;
    const pending = this.#routeBatches.get(place);
    if (pending) {
      this.#addToRouteBatch(pending, message);
      return;
    }
    if (this.#batchMs <= 0) {
      await this.#routeBurst(place, [message], actingUserId);
      return;
    }
    const batch: RouteBatch = { place, actingUserId, messages: [], firstAt: Date.now(), timer: null };
    this.#routeBatches.set(place, batch);
    this.#addToRouteBatch(batch, message);
  }

  #addToRouteBatch(batch: RouteBatch, message: Message): void {
    if (batch.messages.some((m) => m.id === message.id)) return;
    batch.messages.push(message);
    if (batch.timer) clearTimeout(batch.timer);
    batch.timer = setTimeout(() => void this.#flushRouteBatch(batch), batchDelay(message.body, Date.now() - batch.firstAt, this.#batchMs));
    batch.timer.unref?.();
  }

  async #flushRouteBatch(batch: RouteBatch): Promise<void> {
    if (this.#routeBatches.get(batch.place) !== batch) return;
    this.#routeBatches.delete(batch.place);
    try {
      const current = (await Promise.all(batch.messages.map((m) => this.#chat.getMessage(m.id).catch(() => null)))).filter((m): m is ChatMessage => m !== null && !m.deletedAt);
      if (this.#closed || !current.length) return;
      await this.#routeBurst(batch.place, current, batch.actingUserId);
    } catch (err) {
      this.#ctx.log.error({ err }, 'routed agent turn failed');
    }
  }

  /** One routing decision for the burst, then one turn of the picked agent for all its messages. */
  async #routeBurst(place: string, messages: Message[], actingUserId: Id): Promise<void> {
    const pick = await this.#router!.route(messages);
    if (!pick || this.#closed) return;
    const key = turnKey(pick.agentId, messages.at(-1)!, actingUserId);
    // the person @mentioned that agent meanwhile: that turn answers, no routed one on top
    if (this.#turns.has(key) || this.#batches.has(key)) {
      await this.#router!.settle(pick.routing.decisionId, 'agent_failed', 'This person is already talking to an agent here');
      return;
    }
    this.#routedTurns.set(place, pick.agentId);
    try {
      await this.#startTurn(key, this.#newTurn(key), pick.agentId, messages, actingUserId, pick.routing);
    } finally {
      if (this.#routedTurns.get(place) === pick.agentId) this.#routedTurns.delete(place);
    }
  }

  /**
   * A person's message to an agent (idea F4): steered into the turn in progress of that
   * conversation, or collected into a burst that one turn answers once the person pauses.
   * Agent → agent messages, choice answers (always a new turn for the asking agent) and owner
   * commands start their turn right away, as before.
   */
  async #dispatch(agentId: Id, message: Message, actingUserId: Id, depth: number): Promise<void> {
    const human = message.author.kind === 'user' && depth === 0;
    if (!human || choiceAnswerAgent(message) === agentId || isOwnerCommand(message.body)) {
      await this.runTurn(agentId, message, actingUserId, depth);
      return;
    }
    const key = turnKey(agentId, message, actingUserId);
    const turn = this.#turns.get(key);
    if (turn && !turn.cancelled) {
      const step = turn.chain.then(() => this.#steer(agentId, turn, message, actingUserId));
      turn.chain = step.catch(() => {});
      await step;
      return;
    }
    const pending = this.#batches.get(key);
    if (pending) {
      this.#addToBatch(pending, message);
      return;
    }
    if (this.#batchMs <= 0) {
      await this.#startTurn(key, this.#newTurn(key), agentId, [message], actingUserId);
      return;
    }
    const batch: Batch = { key, agentId, actingUserId, messages: [], firstAt: Date.now(), timer: null };
    this.#batches.set(key, batch);
    this.#addToBatch(batch, message);
  }

  #addToBatch(batch: Batch, message: Message): void {
    if (batch.messages.some((m) => m.id === message.id)) return;
    batch.messages.push(message);
    if (batch.timer) clearTimeout(batch.timer);
    const delay = batchDelay(message.body, Date.now() - batch.firstAt, this.#batchMs);
    batch.timer = setTimeout(() => void this.#flush(batch), delay);
    batch.timer.unref?.();
    void this.#emitBatching(message, batch, new Date(Date.now() + delay).toISOString()).catch(() => {});
  }

  async #emitBatching(m: Pick<Message, 'channelId' | 'threadId' | 'conversationId'>, batch: Pick<Batch, 'agentId' | 'actingUserId'>, until: string | null): Promise<void> {
    const channel = await this.#chat.getChannelRow(m.channelId);
    if (!channel) return;
    await this.#ctx.bus.emit(
      'chat.agent.batching',
      { channelId: m.channelId, threadId: m.threadId, conversationId: m.conversationId ?? null, agentId: batch.agentId, userId: batch.actingUserId, until },
      { audience: this.#chat.audience(channel) },
    );
  }

  #newTurn(key: string): Turn {
    const turn: Turn = { replyId: null, runId: null, cancelled: false, queued: [], steered: [], replyGone: false, chain: Promise.resolve() };
    this.#turns.set(key, turn);
    return turn;
  }

  async #flush(batch: Batch): Promise<void> {
    if (this.#batches.get(batch.key) !== batch) return;
    this.#batches.delete(batch.key);
    // registered before any await: what the person sends from now on steers into this turn
    const turn = this.#newTurn(batch.key);
    try {
      await this.#emitBatching(batch.messages[0]!, batch, null).catch(() => {});
      // edited in the meantime → the current text; deleted → left out
      const current = (await Promise.all(batch.messages.map((m) => this.#chat.getMessage(m.id).catch(() => null)))).filter((m): m is ChatMessage => m !== null && !m.deletedAt);
      if (this.#closed || !current.length) {
        if (this.#turns.get(batch.key) === turn) this.#turns.delete(batch.key);
        return;
      }
      await this.#startTurn(batch.key, turn, batch.agentId, current, batch.actingUserId);
    } catch (err) {
      this.#ctx.log.error({ err, agentId: batch.agentId }, 'agent turn failed');
    }
  }

  /** Run a person's turn for `messages`; what arrived meanwhile and was not steered in goes next. */
  async #startTurn(key: string, turn: Turn, agentId: Id, messages: Message[], actingUserId: Id, routed: MessageRouting | null = null): Promise<void> {
    try {
      await this.runTurn(agentId, messages, actingUserId, 0, turn, routed);
    } finally {
      await turn.chain;
      // a message must never point at a reply that does not exist
      if (turn.replyGone && turn.steered.length) await Promise.all(turn.steered.map((id) => this.#chat.annotateMessage(id, { agentSteer: null }).catch(() => {})));
      if (this.#turns.get(key) === turn) this.#turns.delete(key);
    }
    if (!turn.queued.length) return;
    // the queued messages get their own turn now (or none after "Stop"): the marker goes
    await Promise.all(turn.queued.map((m) => this.#chat.annotateMessage(m.id, { agentSteer: null }).catch(() => {})));
    if (turn.cancelled || this.#closed) return;
    const current = (await Promise.all(turn.queued.map((m) => this.#chat.getMessage(m.id).catch(() => null)))).filter((m): m is ChatMessage => m !== null && !m.deletedAt);
    // after a routed turn the follow-up stays routed (it may pass) unless the person @mentioned the agent
    const followRouted = routed && current.every((m) => !m.mentions.some((x) => x.kind === 'agent' && x.id === agentId)) ? routed : null;
    if (current.length && !this.#turns.has(key)) await this.#startTurn(key, this.#newTurn(key), agentId, current, actingUserId, followRouted);
  }

  /** Deliver a message to the running turn, or keep it for the next one (with a visible note). */
  async #steer(agentId: Id, turn: Turn, message: Message, actingUserId: Id): Promise<void> {
    const agents = this.#ctx.services.optional('agents');
    const runId = turn.runId;
    // attachments cannot be handed to a turn in progress; they go with the next turn
    if (runId && turn.replyId && !turn.cancelled && agents?.steerRun && message.attachments.length === 0) {
      const channel = await this.#chat.getChannelRow(message.channelId);
      const name = channel ? (await this.#chat.nameResolver(channel.orgId, [message.author]))(message.author) : 'Someone';
      try {
        await agents.steerRun(runId, steerText(name, message.body), { id: actingUserId, name });
        const mark: AgentSteerMark = { agentId, replyId: turn.replyId, state: 'steered' };
        turn.steered.push(message.id);
        await this.#chat.annotateMessage(message.id, { agentSteer: { ...mark } });
        return;
      } catch (err) {
        // SDK fallback runs are turn based (409 not_steerable), a hive5-core session may not be up yet
        this.#ctx.log.debug({ err, runId }, 'steer not possible: queued for the next turn');
      }
    }
    turn.queued.push(message);
    if (turn.replyId) {
      const mark: AgentSteerMark = { agentId, replyId: turn.replyId, state: 'queued' };
      await this.#chat.annotateMessage(message.id, { agentSteer: { ...mark } }).catch(() => {});
    }
  }

  async runTurn(agentId: Id, triggers: Message | Message[], actingUserId: Id, depth: number, turn?: Turn, routed: MessageRouting | null = null): Promise<ChatMessage | null> {
    const batch = Array.isArray(triggers) ? triggers : [triggers];
    const trigger = batch.at(-1)!;
    const earlier = batch.slice(0, -1);
    const channel = await this.#chat.getChannelRow(trigger.channelId);
    if (!channel) return null;
    const agents = this.#ctx.services.optional('agents');
    if (!agents) {
      await this.#chat.createMessage({
        channelId: channel.id,
        threadId: trigger.threadId,
        author: { kind: 'system' },
        body: renderServerMessage('en', sm('notice.agentUnavailable')),
        metadata: { kind: 'agent_unavailable', agentId, i18n: systemI18n(sm('notice.agentUnavailable')) },
        conversationId: trigger.conversationId ?? null,
      });
      return null;
    }
    const agent = await agents.getAgent(agentId).catch(() => null);
    if (!agent || agent.orgId !== channel.orgId) return null;

    const threadId = trigger.threadId;
    const chainId = chainIdOf(trigger);
    const guest = answersAsGuest(channel.kind, Boolean(await this.#chat.getMember(channel.id, 'agent', agentId)));
    // PLQ-407: a tab of a private conversation is a separate conversation for the agent too
    const conversationId = trigger.conversationId ?? null;
    // PLQ-436: an imported Claude Code conversation is already in the resumed Claude session
    const history = (await this.#chat.recentContext(channel.id, threadId, 30, conversationId)).filter((m) => !m.metadata?.['imported']);
    const imported = conversationId ? ((await this.#chat.conversations.get(conversationId))?.import ?? null) : null;
    const claudeImport = imported?.continuedAt && imported.importedBy === actingUserId ? imported : null;
    const nameOf = await this.#chat.nameResolver(channel.orgId, [...history.map((m) => m.author), trigger.author]);
    const where = channel.kind === 'public' || channel.kind === 'private' ? `channel #${channel.name}` : 'direct message';
    const transcript = renderTranscript(history, { nameOf });
    const attachments = batch.flatMap((m) => m.attachments);
    const attachmentInput = await this.#attachmentInput(trigger.id, attachments);
    const prompt = buildAgentPrompt({
      agentName: agent.name,
      where,
      transcript,
      trigger: { authorName: nameOf(trigger.author), body: trigger.body },
      ...(earlier.length ? { earlier: earlier.map((m) => m.body) } : {}),
      inThread: threadId !== null,
      guest,
      ...(routed ? { routedReason: routed.reason } : {}),
      ...(attachmentInput.promptSuffix ? { attachments: attachmentInput.promptSuffix } : {}),
    });

    const placeholder = await this.#chat.createMessage({
      channelId: channel.id,
      threadId,
      author: { kind: 'agent', id: agentId },
      body: '',
      // a guest's reply is labelled as such; the human who sent the message invited (and pays for) it
      metadata: {
        streaming: true,
        actingUserId,
        agentDepth: depth + 1,
        inReplyTo: trigger.id,
        // F12: the chain this reply belongs to (the human message it started from)
        ...(chainId ? { chainId } : {}),
        ...(earlier.length ? { batchedIds: batch.map((m) => m.id) } : {}),
        ...(guest ? { guest: true, invitedBy: actingUserId } : {}),
        ...(routed ? { routed: { ...routed } } : {}),
      },
      deferAgentMembership: true,
      conversationId,
    });
    const active: ActiveRun = { handle: null, messageId: placeholder.id, channelId: channel.id, cancelled: false };
    this.#active.set(placeholder.id, active);
    if (turn) turn.replyId = placeholder.id;

    const acc = new ReplyAccumulator();
    active.acc = acc;
    let lastEmit = 0;
    let timer: NodeJS.Timeout | null = null;
    const audience = this.#chat.audience(channel);
    const flush = () => {
      timer = null;
      lastEmit = Date.now();
      void this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: acc.text, done: false }, { audience });
    };
    const onEvent = (event: AgentRunEvent) => {
      if (event.type === 'tool_use') void this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: event.name }, { audience });
      if (event.type === 'tool_result') void this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
      if (!acc.push(event)) return;
      // a routed agent may answer just "[PASS]"; nothing is shown until the text can't be one
      if (routed && mayBecomeRouterPass(acc.text)) return;
      const wait = STREAM_THROTTLE_MS - (Date.now() - lastEmit);
      if (wait <= 0) flush();
      else timer ??= setTimeout(flush, wait);
    };

    let status = 'failed';
    let error: string | null = null;
    let result: string | null = null;
    let runId: Id | null = null;
    let off: (() => void) | null = null;
    try {
      // the member's per-conversation runner (PLAN §4a), else the agent's default
      // PLQ-436: a continued Claude Code conversation runs on the importer's device, where it lives
      const runnerTarget = claudeImport ? `device:${claudeImport.deviceId}` : await this.#chat.agentRunnerFor(actingUserId, channel.id).catch(() => null);
      const handle = await agents.runAgent(agentId, {
        prompt,
        actingUserId,
        ...(runnerTarget ? { runnerTarget } : {}),
        ...(attachments.length ? { attachments } : {}),
        context: {
          ...(attachments.length ? { attachments, inlinedAttachmentIds: attachmentInput.inlined } : {}),
          channelId: channel.id,
          ...(threadId ? { threadId } : {}),
          ...(channel.projectId ? { projectId: channel.projectId } : {}),
          // private conversations: every tab resumes its own provider session (agent + channel +
          // tab; the agents module adds the acting user). Long-term memory stays shared.
          ...(isDirectKind(channel.kind) ? { conversationKey: chatConversationKey(channel.id, conversationId), ...(conversationId ? { conversationId } : {}) } : {}),
          ...(claudeImport ? { claudeImport: { deviceId: claudeImport.deviceId, sessionId: claudeImport.sessionId } } : {}),
          transcript,
          chatMessageId: trigger.id,
          // F12: runs of one agent ↔ agent chain (counted by the chain's autonomy brake)
          ...(chainId ? { chainId } : {}),
          runTitle: chatRunTitle(channel, batch.map((m) => m.body).join(' · '), routed !== null),
          ...(routed ? { routedBy: { decisionId: routed.decisionId, score: routed.score } } : {}),
        },
      });
      // subscribed before any await: the run streams from the moment it started and `onEvent`
      // does not replay, so the start of the reply (and its first tool steps) would be lost
      off = handle.onEvent(onEvent);
      active.handle = handle;
      runId = handle.runId;
      if (turn) turn.runId = runId;
      // idea W1: the reply shows its run (steps, tools, time) while it streams; clients on screen
      // get the id now, a reload reads it from the placeholder
      await this.#chat.mergeMessageMetadata(placeholder.id, { runId }).catch(() => {});
      void this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null, runId }, { audience });
      // in a channel the agent becomes a member where it was mentioned; only once a run really
      // started (a refused call, PLAN §15.1 p.3c, or `!off` leaves the channel untouched; owner
      // commands like `!stop` are not a conversation with the agent). Never in a private
      // conversation: there it is a guest for this turn (answersAsGuest).
      if (!guest && !isDirectKind(channel.kind) && !isOwnerCommand(trigger.body) && !(await this.#chat.getMember(channel.id, 'agent', agentId)))
        await this.#chat.addMembers(channel.id, [{ kind: 'agent', id: agentId }], { kind: 'user', id: actingUserId }, { validated: true });
      if (active.cancelled) await handle.cancel('Cancelled in the chat');
      const done = await handle.done;
      status = done.status;
      error = done.error;
      result = done.result;
    } catch (err) {
      error = (err as Error).message || 'Unknown error';
    } finally {
      off?.();
      if (timer) clearTimeout(timer);
      this.#finishing.add(placeholder.id);
      this.#active.delete(placeholder.id);
      // the run is over: a message from now on is queued for the next turn, not steered
      if (turn) {
        turn.runId = null;
        if (active.cancelled || status === 'cancelled') turn.cancelled = true;
      }
    }

    // PLQ-414: the payer has no account / no limit left: no fallback to anyone else's account;
    // the message carries `payerBlocked` and the chat offers "Hand off…" to the payer
    const blocked: PayerBlockReason | null = status === 'failed' && runId ? payerBlockReason(error) : null;
    let body = acc.text || result?.trim() || '';
    // idea F3: a routed turn that passed, or never started (refused, no module), leaves no trace in
    // the conversation; only the router log says what happened
    if (routed && ((status === 'succeeded' && isRouterPass(body)) || runId === null)) {
      await this.#router?.settle(routed.decisionId, runId === null ? 'agent_failed' : 'passed', runId === null ? (error ?? undefined) : undefined);
      if (turn) turn.replyGone = true;
      await this.#chat.discardPlaceholder(placeholder.id);
      await this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: '', done: true }, { audience });
      await this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
      this.#finishing.delete(placeholder.id);
      return null;
    }
    // the turn ended with a choice card and nothing else to say: the card is the answer
    if (status === 'succeeded' && !body && runId && (await this.#chat.runPostedChoices(runId))) {
      if (turn) turn.replyGone = true;
      await this.#chat.discardPlaceholder(placeholder.id);
      await this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: '', done: true }, { audience });
      await this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
      this.#finishing.delete(placeholder.id);
      return null;
    }
    if (status === 'cancelled') body = `${body}${body ? '\n\n' : ''}_Reply stopped._`;
    else if (blocked) body = `${body}${body ? '\n\n' : ''}> ⚠️ ${payerBlockedText(blocked, nameOf(trigger.author))}`;
    else if (status !== 'succeeded') body = `${body}${body ? '\n\n' : ''}> ⚠️ The agent could not reply: ${error ?? 'unknown error'}`;
    else if (!body) body = '_(no reply)_';

    // PLQ-414: the human behind the trigger paid (their Claude limit): "on the limit of: …"; only for
    // turns that really started a run (not refusals or owner commands)
    const paid = runId !== null && !isOwnerCommand(trigger.body);
    const final = await this.#chat.finalizeMessage(placeholder.id, body, {
      streaming: false,
      runId,
      status,
      ...(paid ? { payerId: actingUserId } : {}),
      ...(blocked ? { payerBlocked: blocked } : {}),
    });
    await this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: final?.body ?? body, done: true }, { audience });
    await this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
    this.#finishing.delete(placeholder.id);
    // the finished reply may mention other agents (delegation), bounded by MAX_AGENT_DEPTH
    if (final && status === 'succeeded') await this.handleMessage(final);
    return final;
  }

  /**
   * Text attachments of the trigger are inlined into the prompt here (works with every runner);
   * images and binary files go to the agents module as `RunAgentOptions.attachments` (with
   * `context.inlinedAttachmentIds`) to be materialized in the run's workspace / image input.
   */
  async #attachmentInput(triggerId: Id, attachments: Message['attachments']): Promise<{ promptSuffix: string; inlined: Id[] }> {
    if (!attachments.length) return { promptSuffix: '', inlined: [] };
    const files = this.#ctx.services.optional('files');
    if (!files) return { promptSuffix: `Attachments: ${attachments.map((a) => a.name).join(', ')}.`, inlined: [] };
    try {
      const input = await files.prepareRunInput({ attachments, runId: triggerId, textOnly: true });
      return { promptSuffix: input.promptSuffix, inlined: input.inlined };
    } catch (err) {
      this.#ctx.log.warn({ err, messageId: triggerId }, 'attachment input failed');
      return { promptSuffix: `Attachments: ${attachments.map((a) => a.name).join(', ')}.`, inlined: [] };
    }
  }

  /**
   * F7: the reply of a run paused near the payer's limit says so (`metadata.limitPaused`) instead of
   * "Writing a reply…"; the text streamed so far is stored with it (the update carries the body).
   */
  async markPaused(runId: Id, paused: boolean, reason: LimitPauseReason = 'limit'): Promise<void> {
    await this.#annotateWaiting(runId, { limitPaused: paused, pauseReason: reason });
  }

  /** PLQ-433: the reply of a plan-first run waiting on its plan (`metadata.planWaiting`); the plan card is under it */
  async markPlanWaiting(runId: Id, waiting: boolean): Promise<void> {
    await this.#annotateWaiting(runId, { planWaiting: waiting });
  }

  async #annotateWaiting(runId: Id, flag: { limitPaused: boolean; pauseReason: LimitPauseReason } | { planWaiting: boolean }): Promise<void> {
    const [row] = await this.#chat.db<{ id: Id }[]>`
      SELECT id FROM chat_messages WHERE metadata ->> 'runId' = ${runId} AND metadata @> '{"streaming": true}'::jsonb AND deleted_at IS NULL LIMIT 1`;
    if (!row) return;
    const text = this.#active.get(row.id)?.acc?.text;
    if (text) await this.#chat.db`UPDATE chat_messages SET body = ${text} WHERE id = ${row.id} AND metadata @> '{"streaming": true}'::jsonb`;
    await this.#chat.annotateMessage(row.id, flag);
  }

  /**
   * F7: the placeholder of a run nobody in this process streams into any more (the run was paused
   * near the payer's limit, the server restarted, then it continued): finish it with the result.
   */
  async finishOrphanReply(runId: Id, done: { status: string; result: string | null; error: string | null }): Promise<void> {
    const [row] = await this.#chat.db<{ id: Id }[]>`
      SELECT id FROM chat_messages WHERE metadata ->> 'runId' = ${runId} AND metadata @> '{"streaming": true}'::jsonb AND deleted_at IS NULL LIMIT 1`;
    if (!row || this.#active.has(row.id) || this.#finishing.has(row.id)) return;
    const message = await this.#chat.getMessage(row.id);
    if (!message) return;
    const channel = await this.#chat.getChannelRow(message.channelId);
    if (!channel) return;
    let body = message.body.trim() || done.result?.trim() || '';
    if (done.status === 'cancelled') body = `${body}${body ? '\n\n' : ''}_Reply stopped._`;
    else if (done.status !== 'succeeded') body = `${body}${body ? '\n\n' : ''}> ⚠️ The agent could not reply: ${done.error ?? 'unknown error'}`;
    else if (!body) body = '_(no reply)_';
    const payerId = typeof message.metadata['actingUserId'] === 'string' ? message.metadata['actingUserId'] : null;
    const final = await this.#chat.finalizeMessage(message.id, body, { streaming: false, runId, status: done.status, ...(payerId ? { payerId } : {}) });
    const audience = this.#chat.audience(channel);
    await this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: message.id, text: final?.body ?? body, done: true }, { audience });
    if (final && done.status === 'succeeded') await this.handleMessage(final);
  }

  /** Cancel the run streaming into `messageId`. Returns false when nothing is running. */
  async cancel(messageId: Id): Promise<boolean> {
    const run = this.#active.get(messageId);
    if (!run) return false;
    run.cancelled = true;
    await run.handle?.cancel('Cancelled in the chat');
    return true;
  }

  isActive(messageId: Id): boolean {
    return this.#active.has(messageId);
  }

  async cancelAll(): Promise<void> {
    this.#closed = true;
    for (const batch of this.#batches.values()) if (batch.timer) clearTimeout(batch.timer);
    this.#batches.clear();
    for (const batch of this.#routeBatches.values()) if (batch.timer) clearTimeout(batch.timer);
    this.#routeBatches.clear();
    await Promise.allSettled([...this.#active.keys()].map((id) => this.cancel(id)));
  }
}
