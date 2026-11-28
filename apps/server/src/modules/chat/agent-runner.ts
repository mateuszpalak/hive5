import { payerBlockReason, type AgentRunEvent, type AgentRunHandle, type Id, type Message, type PayerBlockReason } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { Chat, ChatMessage } from './service.ts';
import { renderTranscript } from './transcript.ts';
import { MENTION_RE, stripMentionMarkup } from './mentions.ts';
import { isDirectKind } from './conversations.ts';

/** Provider-session key of a chat conversation: one per DM tab (`main` = the main tab). */
export function chatConversationKey(channelId: Id, conversationId: Id | null): string {
  return `chat:${channelId}:${conversationId ?? 'main'}`;
}

/** `!stop` / `!reset` / `!off` / `!on` addressed to an agent (executed by the agents module, PLAN §15.1 p.3d). */
export function isOwnerCommand(body: string): boolean {
  const text = body.replace(MENTION_RE, ' ').replace(/(^|\s)@[\p{L}\p{N}][\p{L}\p{N}._-]*/gu, ' ').trim();
  return /^!(stop|reset|off|on)[.!]?$/i.test(text);
}

/**
 * A private conversation (DM, group DM) is defined by its members (`dm_key`), so an agent
 * mentioned there that is not a member answers that one turn as a guest instead of joining —
 * otherwise a 1:1 with agent A would silently become a 3-way conversation under the 1:1's key
 * and „Napisz wiadomość” to A would keep landing in it. Channels keep the join-on-mention rule.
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
 * F12: the chain a message belongs to — the human message it started from. A person's message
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
  inThread: boolean;
  /** markdown about the trigger's attachments (inlined text files, other file names) */
  attachments?: string;
  /** mentioned in a private conversation it is not part of: answers this one message only */
  guest?: boolean;
}): string {
  return [
    `Jesteś agentem „${input.agentName}” w czacie zespołu Hive5 (${input.where}).`,
    ...(input.guest
      ? ['Zaproszono Cię wzmianką do tej prywatnej rozmowy jako gościa: odpowiadasz tylko na tę jedną wiadomość i nie zostajesz uczestnikiem rozmowy.']
      : []),
    'Poniżej ostatnie wiadomości rozmowy (najstarsze pierwsze):',
    '',
    '<transcript>',
    input.transcript,
    '</transcript>',
    '',
    `Odpowiedz na ostatnią wiadomość od ${input.trigger.authorName}${input.inThread ? ' (w wątku)' : ''}:`,
    '',
    stripMentionMarkup(input.trigger.body) || '(wiadomość bez tekstu — tylko załączniki)',
    '',
    ...(input.attachments ? [input.attachments, ''] : []),
    'Twoja odpowiedź zostanie opublikowana w czacie jako wiadomość markdown — pisz zwięźle, w języku rozmówcy.',
  ].join('\n');
}

/** Reply text of a chat turn that could not run on the caller's account (PLQ-414). */
export function payerBlockedText(reason: PayerBlockReason, callerName: string): string {
  return reason === 'no_account'
    ? `Nie odpowiedziałem: ${callerName} nie ma połączonego konta Claude, a odpowiadam na limicie osoby, która mnie wywołała.`
    : `Nie odpowiedziałem: limit Claude osoby ${callerName} jest wyczerpany, a odpowiadam na limicie osoby, która mnie wywołała.`;
}

/** Title of a chat-started run for lists: the person's message, not the wrapper prompt. */
export function chatRunTitle(channel: { kind: string; name: string }, body: string): string {
  const text = stripMentionMarkup(body).replace(/\s+/g, ' ').trim();
  const where = channel.kind === 'public' || channel.kind === 'private' ? `Wzmianka w #${channel.name}` : 'Wiadomość prywatna';
  const short = text.length > 160 ? `${text.slice(0, 159)}…` : text;
  return short ? `${where}: ${short}` : `${where} (załączniki)`;
}

interface ActiveRun {
  handle: AgentRunHandle | null;
  messageId: Id;
  channelId: Id;
  cancelled: boolean;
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

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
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
    const { agentIds, actingUserId, depth } = await this.targetsFor(message);
    if (!actingUserId || agentIds.length === 0) return;
    // F12: agents calling each other without a human message in between — the chain's autonomy brake
    if (message.author.kind === 'agent' && !(await this.#chainAllows(message, actingUserId, agentIds))) return;
    await Promise.all(agentIds.map((agentId) => this.runTurn(agentId, message, actingUserId, depth)));
  }

  /** F12: „Kontynuuj (+N)” on a braked chain — start the runs it stopped at (still addressed by the message). */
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

  async runTurn(agentId: Id, trigger: Message, actingUserId: Id, depth: number): Promise<ChatMessage | null> {
    const channel = await this.#chat.getChannelRow(trigger.channelId);
    if (!channel) return null;
    const agents = this.#ctx.services.optional('agents');
    if (!agents) {
      await this.#chat.createMessage({
        channelId: channel.id,
        threadId: trigger.threadId,
        author: { kind: 'system' },
        body: 'Moduł agentów jest niedostępny — agent nie może teraz odpowiedzieć.',
        metadata: { kind: 'agent_unavailable', agentId },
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
    const history = await this.#chat.recentContext(channel.id, threadId, 30, conversationId);
    const nameOf = await this.#chat.nameResolver(channel.orgId, [...history.map((m) => m.author), trigger.author]);
    const where = channel.kind === 'public' || channel.kind === 'private' ? `kanał #${channel.name}` : 'wiadomość prywatna';
    const transcript = renderTranscript(history, { nameOf });
    const attachmentInput = await this.#attachmentInput(trigger);
    const prompt = buildAgentPrompt({
      agentName: agent.name,
      where,
      transcript,
      trigger: { authorName: nameOf(trigger.author), body: trigger.body },
      inThread: threadId !== null,
      guest,
      ...(attachmentInput.promptSuffix ? { attachments: attachmentInput.promptSuffix } : {}),
    });

    const placeholder = await this.#chat.createMessage({
      channelId: channel.id,
      threadId,
      author: { kind: 'agent', id: agentId },
      body: '',
      // a guest's reply is labelled as such; the human who sent the message invited (and pays for) it
      metadata: { streaming: true, actingUserId, agentDepth: depth + 1, inReplyTo: trigger.id, ...(chainId ? { chainId } : {}), ...(guest ? { guest: true, invitedBy: actingUserId } : {}) },
      deferAgentMembership: true,
      conversationId,
    });
    const active: ActiveRun = { handle: null, messageId: placeholder.id, channelId: channel.id, cancelled: false };
    this.#active.set(placeholder.id, active);

    const acc = new ReplyAccumulator();
    let lastEmit = 0;
    let timer: NodeJS.Timeout | null = null;
    const audience = this.#chat.audience(channel);
    const flush = () => {
      timer = null;
      lastEmit = Date.now();
      void this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: acc.text, done: false }, { audience });
    };
    const onEvent = (event: AgentRunEvent) => {
      if (event.type === 'tool_use')
        void this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: event.name }, { audience });
      if (event.type === 'tool_result')
        void this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
      if (!acc.push(event)) return;
      const wait = STREAM_THROTTLE_MS - (Date.now() - lastEmit);
      if (wait <= 0) flush();
      else timer ??= setTimeout(flush, wait);
    };

    let status = 'failed';
    let error: string | null = null;
    let result: string | null = null;
    let runId: Id | null = null;
    try {
      // the member's per-conversation runner (PLAN §4a), else the agent's default
      const runnerTarget = await this.#chat.agentRunnerFor(actingUserId, channel.id).catch(() => null);
      const handle = await agents.runAgent(agentId, {
        prompt,
        actingUserId,
        ...(runnerTarget ? { runnerTarget } : {}),
        ...(trigger.attachments.length ? { attachments: trigger.attachments } : {}),
        context: {
          ...(trigger.attachments.length ? { attachments: trigger.attachments, inlinedAttachmentIds: attachmentInput.inlined } : {}),
          channelId: channel.id,
          ...(threadId ? { threadId } : {}),
          ...(channel.projectId ? { projectId: channel.projectId } : {}),
          // private conversations: every tab resumes its own provider session (agent + channel +
          // tab; the agents module adds the acting user). Long-term memory stays shared.
          ...(isDirectKind(channel.kind) ? { conversationKey: chatConversationKey(channel.id, conversationId), ...(conversationId ? { conversationId } : {}) } : {}),
          transcript,
          chatMessageId: trigger.id,
          // F12: runs of one agent ↔ agent chain (counted by the chain's autonomy brake)
          ...(chainId ? { chainId } : {}),
          runTitle: chatRunTitle(channel, trigger.body),
        },
      });
      active.handle = handle;
      runId = handle.runId;
      // idea W1: the reply shows its run (steps, tools, time) while it streams — clients on screen
      // get the id now, a reload reads it from the placeholder
      await this.#chat.mergeMessageMetadata(placeholder.id, { runId }).catch(() => {});
      void this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null, runId }, { audience });
      // in a channel the agent becomes a member where it was mentioned — only once a run really
      // started (a refused call, PLAN §15.1 p.3c, or `!off` leaves the channel untouched; owner
      // commands like `!stop` are not a conversation with the agent). Never in a private
      // conversation: there it is a guest for this turn (answersAsGuest).
      if (!guest && !isDirectKind(channel.kind) && !isOwnerCommand(trigger.body) && !(await this.#chat.getMember(channel.id, 'agent', agentId)))
        await this.#chat.addMembers(channel.id, [{ kind: 'agent', id: agentId }], { kind: 'user', id: actingUserId }, { validated: true });
      if (active.cancelled) await handle.cancel('Anulowano w czacie');
      const off = handle.onEvent(onEvent);
      const done = await handle.done;
      off();
      status = done.status;
      error = done.error;
      result = done.result;
    } catch (err) {
      error = (err as Error).message || 'Nieznany błąd';
    } finally {
      if (timer) clearTimeout(timer);
      this.#finishing.add(placeholder.id);
      this.#active.delete(placeholder.id);
    }

    // PLQ-414: the payer has no account / no limit left — no fallback to anyone else's account;
    // the message carries `payerBlocked` and the chat offers „Zleć wykonanie…” to the payer
    const blocked: PayerBlockReason | null = status === 'failed' && runId ? payerBlockReason(error) : null;
    let body = acc.text || result?.trim() || '';
    // the turn ended with a choice card and nothing else to say: the card is the answer
    if (status === 'succeeded' && !body && runId && (await this.#chat.runPostedChoices(runId))) {
      await this.#chat.discardPlaceholder(placeholder.id);
      await this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: '', done: true }, { audience });
      await this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
      this.#finishing.delete(placeholder.id);
      return null;
    }
    if (status === 'cancelled') body = `${body}${body ? '\n\n' : ''}_Odpowiedź przerwana._`;
    else if (blocked) body = `${body}${body ? '\n\n' : ''}> ⚠️ ${payerBlockedText(blocked, nameOf(trigger.author))}`;
    else if (status !== 'succeeded') body = `${body}${body ? '\n\n' : ''}> ⚠️ Agent nie mógł odpowiedzieć: ${error ?? 'nieznany błąd'}`;
    else if (!body) body = '_(brak odpowiedzi)_';

    // PLQ-414: the human behind the trigger paid (their Claude limit) — „na limicie: …”; only for
    // turns that really started a run (not refusals or owner commands)
    const paid = runId !== null && !isOwnerCommand(trigger.body);
    const final = await this.#chat.finalizeMessage(placeholder.id, body, { streaming: false, runId, status, ...(paid ? { payerId: actingUserId } : {}), ...(blocked ? { payerBlocked: blocked } : {}) });
    await this.#ctx.bus.emit('chat.message.streaming', { channelId: channel.id, messageId: placeholder.id, text: final?.body ?? body, done: true }, { audience });
    await this.#ctx.bus.emit('chat.agent.activity', { channelId: channel.id, messageId: placeholder.id, agentId, activity: null }, { audience });
    this.#finishing.delete(placeholder.id);
    // the finished reply may mention other agents (delegation) — bounded by MAX_AGENT_DEPTH
    if (final && status === 'succeeded') await this.handleMessage(final);
    return final;
  }

  /**
   * Text attachments of the trigger are inlined into the prompt here (works with every runner);
   * images and binary files go to the agents module as `RunAgentOptions.attachments` (with
   * `context.inlinedAttachmentIds`) to be materialized in the run's workspace / image input.
   */
  async #attachmentInput(trigger: Message): Promise<{ promptSuffix: string; inlined: Id[] }> {
    if (!trigger.attachments.length) return { promptSuffix: '', inlined: [] };
    const files = this.#ctx.services.optional('files');
    if (!files) return { promptSuffix: `Załączniki: ${trigger.attachments.map((a) => a.name).join(', ')}.`, inlined: [] };
    try {
      const input = await files.prepareRunInput({ attachments: trigger.attachments, runId: trigger.id, textOnly: true });
      return { promptSuffix: input.promptSuffix, inlined: input.inlined };
    } catch (err) {
      this.#ctx.log.warn({ err, messageId: trigger.id }, 'attachment input failed');
      return { promptSuffix: `Załączniki: ${trigger.attachments.map((a) => a.name).join(', ')}.`, inlined: [] };
    }
  }

  /**
   * F7: the placeholder of a run nobody in this process streams into any more (the run was paused
   * near the payer's limit, the server restarted, then it continued) — finish it with the result.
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
    if (done.status === 'cancelled') body = `${body}${body ? '\n\n' : ''}_Odpowiedź przerwana._`;
    else if (done.status !== 'succeeded') body = `${body}${body ? '\n\n' : ''}> ⚠️ Agent nie mógł odpowiedzieć: ${done.error ?? 'nieznany błąd'}`;
    else if (!body) body = '_(brak odpowiedzi)_';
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
    await run.handle?.cancel('Anulowano w czacie');
    return true;
  }

  isActive(messageId: Id): boolean {
    return this.#active.has(messageId);
  }

  async cancelAll(): Promise<void> {
    await Promise.allSettled([...this.#active.keys()].map((id) => this.cancel(id)));
  }
}
