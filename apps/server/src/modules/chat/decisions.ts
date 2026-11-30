import {
  MAX_DECISION_TIMEOUT_SECONDS,
  choicesFallbackText,
  decisionChoiceOptions,
  type ChatDecisionsService,
  type ChoiceAnswer,
  type ChoiceKey,
  type ChoiceOption,
  type Decision,
  type DecisionStatus,
  type Id,
  type IsoDate,
  type MessageChoices,
  type RequestDecisionInput,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound } from '../../sdk.ts';
import { MAX_BODY, messageLink, type Chat, type ChatMessage } from './service.ts';
import type { ChannelRow } from './types.ts';

/**
 * PLQ-432 — decision requests (`request_decision`, `hive ask`). The row in `chat_decisions` is the
 * source of truth; the card (`metadata.choices.decision`) mirrors its answer. Answering goes through
 * `POST /messages/:id/choice` like any choice card, but resolves the decision instead of posting a
 * reply (nothing starts an agent turn). Waiters are woken by `chat.decision.changed` and re-read the
 * row every few seconds, so a missed wake-up only delays them.
 */

const RECHECK_MS = 5_000;
const MAX_TIMER_MS = 2 ** 31 - 1;
const NO_ADDRESSEE = new Set(['', 'channel', 'kanał', 'kanal', 'anyone', 'wszyscy']);

interface DecisionRow {
  id: Id;
  orgId: Id;
  channelId: Id;
  messageId: Id | null;
  askedByKind: 'agent' | 'user';
  askedById: Id;
  onBehalfOf: Id | null;
  runId: Id | null;
  tokenId: Id | null;
  tokenName: string | null;
  question: string;
  options: ChoiceOption[];
  allowFreeText: boolean;
  context: string | null;
  addressedTo: Id | null;
  status: DecisionStatus;
  answerKey: ChoiceKey | null;
  answerText: string | null;
  answeredBy: Id | null;
  answeredAt: IsoDate | null;
  expiresAt: IsoDate;
  createdAt: IsoDate;
  threadId: Id | null;
  conversationId: Id | null;
}

const ROW_SQL = `
  SELECT d.id, d.org_id, d.channel_id, d.message_id, d.asked_by_kind, d.asked_by_id, d.on_behalf_of, d.run_id, d.token_id,
         t.name AS token_name, d.question, d.options, d.allow_free_text, d.context, d.addressed_to, d.status,
         d.answer_key, d.answer_text, d.answered_by, d.answered_at, d.expires_at, d.created_at,
         m.thread_id, m.conversation_id
  FROM chat_decisions d
  LEFT JOIN chat_decision_tokens t ON t.id = d.token_id
  LEFT JOIN chat_messages m ON m.id = d.message_id`;

export class ChatDecisions implements ChatDecisionsService {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;
  readonly #waiters = new Map<Id, Set<() => void>>();

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
    ctx.bus.on('chat.decision.changed', ({ decision }) => this.#wake(decision.id));
  }

  async request(input: RequestDecisionInput): Promise<Decision> {
    const { asker } = input;
    const askerUserId = asker.kind === 'agent' ? asker.onBehalfOf : asker.id;
    if (input.key) {
      const existing = await this.#byKey(input.orgId, asker.kind, asker.id, input.key);
      if (existing) return existing;
    }
    const now = Date.now();
    const expiresMs = input.expiresAt.getTime();
    if (!Number.isFinite(expiresMs) || expiresMs <= now) throw badRequest('The answer deadline must be in the future');
    if (expiresMs > now + MAX_DECISION_TIMEOUT_SECONDS * 1000 + 60_000) throw badRequest('A decision can be awaited for at most 7 days');
    const options = decisionChoiceOptions(input.options);

    const wanted = input.addressee?.trim().replace(/^@/, '') ?? '';
    let addressee = NO_ADDRESSEE.has(wanted.toLowerCase()) ? null : await this.#findPerson(input.orgId, wanted);
    if (wanted && !NO_ADDRESSEE.has(wanted.toLowerCase()) && !addressee) throw badRequest(`Person "${wanted}" not found in the organization`);

    let channelId = input.channelId ?? (asker.kind === 'user' ? (asker.tokenChannelId ?? null) : null);
    if (!channelId) channelId = await this.#directChannel(input, addressee?.id ?? null);
    const channel = await this.#chat.getChannelRow(channelId);
    if (!channel || channel.orgId !== input.orgId) throw notFound('Channel not found');
    if (asker.kind === 'user') {
      if (asker.tokenChannelId && asker.tokenChannelId !== channel.id) throw forbidden('This token can only ask on its own channel');
      if (!(await this.#chat.canWrite(asker.id, channel.id))) throw forbidden('You cannot write in this conversation');
    }
    addressee ??= await this.#dmPerson(channel, askerUserId, asker.kind);
    if (addressee && !(await this.#chat.canRead(addressee.id, channel.id))) throw badRequest(`${addressee.name} has no access to this conversation`);

    const [created] = await this.#chat.db<{ id: Id }[]>`
      INSERT INTO chat_decisions (org_id, channel_id, asked_by_kind, asked_by_id, on_behalf_of, run_id, token_id, client_key,
                                  question, options, allow_free_text, context, addressed_to, expires_at)
      VALUES (${input.orgId}, ${channel.id}, ${asker.kind}, ${asker.id}, ${askerUserId}, ${asker.kind === 'agent' ? asker.runId : null},
              ${asker.kind === 'user' ? asker.tokenId : null}, ${input.key ?? null}, ${input.question}, ${this.#chat.db.json(options as never)},
              ${input.allowFreeText}, ${input.context?.trim() || null}, ${addressee?.id ?? null}, ${input.expiresAt.toISOString()})
      ON CONFLICT DO NOTHING
      RETURNING id`;
    if (!created) {
      const raced = input.key ? await this.#byKey(input.orgId, asker.kind, asker.id, input.key) : null;
      if (raced) return raced;
      throw conflict('Could not save the decision request');
    }
    const tokenName = asker.kind === 'user' && asker.tokenId ? await this.#tokenName(asker.tokenId) : null;
    const context = input.context?.trim() || null;
    const choices: MessageChoices = {
      question: input.question,
      options,
      allowOther: input.allowFreeText,
      multiple: false,
      agentId: asker.kind === 'agent' ? asker.id : null,
      addressedTo: addressee?.id ?? null,
      expiresAt: input.expiresAt.toISOString(),
      decision: { id: created.id, via: asker.kind === 'agent' ? 'agent' : 'token', ...(context ? { context } : {}), ...(tokenName ? { tokenName } : {}) },
    };
    const body = [choicesFallbackText(input.question, options, input.allowFreeText), ...(context ? ['', context] : [])].join('\n').slice(0, MAX_BODY);
    let message: ChatMessage;
    try {
      message = await this.#chat.createMessage({
        channelId: channel.id,
        orgId: input.orgId,
        author: asker.kind === 'agent' ? { kind: 'agent', id: asker.id } : { kind: 'user', id: asker.id },
        body,
        ...(asker.kind === 'agent' ? { onBehalfOf: asker.onBehalfOf } : {}),
        ...(input.threadId ? { threadId: input.threadId } : {}),
        ...(input.conversationId ? { conversationId: input.conversationId } : {}),
        metadata: { decisionId: created.id, choices: choices as never, ...(asker.kind === 'agent' && asker.runId ? { agentRunId: asker.runId } : {}) },
      });
    } catch (err) {
      await this.#chat.db`DELETE FROM chat_decisions WHERE id = ${created.id}`;
      throw err;
    }
    await this.#chat.db`UPDATE chat_decisions SET message_id = ${message.id} WHERE id = ${created.id}`;
    await this.#ctx.audit({
      orgId: input.orgId,
      actor: asker.kind === 'agent' ? { kind: 'agent', id: asker.id } : { kind: 'user', id: asker.id },
      action: 'chat.decision.request',
      target: `decision:${created.id}`,
      data: { channelId: channel.id, via: asker.kind === 'agent' ? 'agent' : 'token', addressed: Boolean(addressee) },
    });
    return (await this.get(created.id))!;
  }

  async get(decisionId: Id): Promise<Decision | null> {
    const row = await this.#row(decisionId);
    return row ? this.#toDecision(row) : null;
  }

  async wait(decisionId: Id, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<Decision> {
    const deadline = Date.now() + Math.max(0, opts.timeoutMs);
    for (;;) {
      let row = await this.#row(decisionId);
      if (!row) throw notFound('Decision request not found');
      if (row.status === 'pending' && new Date(row.expiresAt).getTime() <= Date.now()) row = (await this.#expire(decisionId)) ?? (await this.#row(decisionId))!;
      const left = Math.min(deadline, new Date(row.expiresAt).getTime() + 50) - Date.now();
      if (row.status !== 'pending' || left <= 0 || opts.signal?.aborted) return this.#toDecision(row);
      await this.#sleep(decisionId, Math.min(left, RECHECK_MS), opts.signal);
    }
  }

  async cancel(decisionId: Id): Promise<void> {
    const [row] = await this.#chat.db<{ id: Id }[]>`
      UPDATE chat_decisions SET status = 'cancelled' WHERE id = ${decisionId} AND status = 'pending' RETURNING id`;
    if (!row) return;
    const decision = (await this.#row(decisionId))!;
    if (decision.messageId) {
      await this.#chat.db`
        UPDATE chat_messages SET metadata = jsonb_set(metadata, '{choices,decision,cancelled}', 'true'::jsonb)
        WHERE id = ${decision.messageId} AND metadata->'choices' ? 'decision'`;
      await this.#emitCard(decision.messageId);
    }
    await this.#emitChanged(decision);
  }

  /** Answer the card of a decision (called by ChatChoices for cards with `choices.decision`). */
  async answerCard(userId: Id, card: ChatMessage, choices: MessageChoices, keys: ChoiceKey[], other: string | undefined): Promise<ChatMessage> {
    const decisionId = choices.decision!.id;
    const row = await this.#row(decisionId);
    if (!row || row.messageId !== card.id) throw notFound('Decision request not found');
    if (keys.length > 1) throw badRequest('Choose one answer');
    const key = keys[0] ?? null;
    const answeredAt = new Date().toISOString();
    const answer: ChoiceAnswer = { userId, keys, ...(other ? { other } : {}), answeredAt };
    const claimed = await this.#chat.db.begin(async (tx) => {
      const [won] = await tx<{ id: Id }[]>`
        UPDATE chat_decisions SET status = 'answered', answer_key = ${key}, answer_text = ${other ?? null}, answered_by = ${userId}, answered_at = ${answeredAt}
        WHERE id = ${decisionId} AND status = 'pending' AND expires_at > now()
        RETURNING id`;
      if (!won) return false;
      await tx`
        UPDATE chat_messages SET metadata = jsonb_set(metadata, '{choices,answer}', ${tx.json(answer as never)})
        WHERE id = ${card.id}`;
      return true;
    });
    if (!claimed) throw await this.#refusal(decisionId);
    const updated = (await this.#chat.getMessage(card.id))!;
    await this.#emitCard(card.id, updated);
    const decision = (await this.#row(decisionId))!;
    await this.#emitChanged(decision);
    await this.#ctx.audit({
      orgId: row.orgId,
      actor: { kind: 'user', id: userId },
      action: 'chat.decision.answer',
      target: `decision:${decisionId}`,
      data: { key, other: Boolean(other) },
    });
    return updated;
  }

  // ---- internals ---------------------------------------------------------------------------------

  async #refusal(decisionId: Id): Promise<Error> {
    let row = await this.#row(decisionId);
    if (row?.status === 'pending') row = (await this.#expire(decisionId)) ?? row;
    if (!row) return notFound('Decision request not found');
    if (row.status === 'answered' && row.answeredBy) {
      const name = (await this.#chat.nameResolver(row.orgId, [{ kind: 'user', id: row.answeredBy }]))({ kind: 'user', id: row.answeredBy });
      return conflict(`This question was already answered: ${name}`, { answeredBy: { id: row.answeredBy, name }, answeredAt: row.answeredAt });
    }
    if (row.status === 'cancelled') return conflict('The question was withdrawn');
    return conflict('The time to answer is over');
  }

  async #expire(decisionId: Id): Promise<DecisionRow | null> {
    const [row] = await this.#chat.db<{ id: Id }[]>`
      UPDATE chat_decisions SET status = 'expired' WHERE id = ${decisionId} AND status = 'pending' AND expires_at <= now() RETURNING id`;
    if (!row) return null;
    const decision = (await this.#row(decisionId))!;
    await this.#emitChanged(decision);
    return decision;
  }

  async #emitCard(messageId: Id, message?: ChatMessage): Promise<void> {
    const m = message ?? (await this.#chat.getMessage(messageId));
    const channel = m ? await this.#chat.getChannelRow(m.channelId) : null;
    if (m && channel) await this.#ctx.bus.emit('chat.message.updated', { message: m }, { audience: this.#chat.audience(channel) });
  }

  async #emitChanged(row: DecisionRow): Promise<void> {
    const channel = await this.#chat.getChannelRow(row.channelId);
    const decision = await this.#toDecision(row);
    const audience = [...(channel ? [this.#chat.audience(channel)].flat() : []), ...(row.onBehalfOf ? [{ users: [row.onBehalfOf] }] : [])];
    await this.#ctx.bus.emit('chat.decision.changed', { decision }, { audience });
    if (row.addressedTo) await this.#ctx.bus.emit('inbox.changed', { userId: row.addressedTo }, { audience: { users: [row.addressedTo] } });
  }

  #wake(decisionId: Id): void {
    const set = this.#waiters.get(decisionId);
    if (!set) return;
    this.#waiters.delete(decisionId);
    for (const wake of set) wake();
  }

  #sleep(decisionId: Id, ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const set = this.#waiters.get(decisionId) ?? new Set<() => void>();
      this.#waiters.set(decisionId, set);
      const done = () => {
        clearTimeout(timer);
        set.delete(done);
        if (set.size === 0 && this.#waiters.get(decisionId) === set) this.#waiters.delete(decisionId);
        signal?.removeEventListener('abort', done);
        resolve();
      };
      const timer = setTimeout(done, Math.min(Math.max(ms, 0), MAX_TIMER_MS));
      set.add(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  async #row(decisionId: Id): Promise<DecisionRow | null> {
    if (!/^[0-9a-f-]{36}$/i.test(decisionId)) return null;
    const [row] = await this.#chat.db.unsafe<DecisionRow[]>(`${ROW_SQL} WHERE d.id = $1`, [decisionId]);
    return row ?? null;
  }

  async #byKey(orgId: Id, kind: 'agent' | 'user', askerId: Id, key: string): Promise<Decision | null> {
    const [row] = await this.#chat.db.unsafe<DecisionRow[]>(`${ROW_SQL} WHERE d.org_id = $1 AND d.asked_by_kind = $2 AND d.asked_by_id = $3 AND d.client_key = $4`, [orgId, kind, askerId, key]);
    return row ? this.#toDecision(row) : null;
  }

  async #tokenName(tokenId: Id): Promise<string | null> {
    const [row] = await this.#chat.db<{ name: string }[]>`SELECT name FROM chat_decision_tokens WHERE id = ${tokenId}`;
    return row?.name ?? null;
  }

  async #findPerson(orgId: Id, query: string): Promise<{ id: Id; name: string } | null> {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const members = await this.#ctx.identity.listMembers(orgId);
    const found =
      members.find((m) => m.userId === query.trim() || m.user.email.toLowerCase() === q || m.user.email.split('@')[0]?.toLowerCase() === q) ??
      members.find((m) => m.user.name.toLowerCase() === q) ??
      (() => {
        const prefixed = members.filter((m) => m.user.name.toLowerCase().startsWith(q));
        return prefixed.length === 1 ? prefixed[0] : undefined;
      })();
    return found ? { id: found.userId, name: found.user.name } : null;
  }

  /** No channel given: a DM — agents with the person they work for, people with the addressee. */
  async #directChannel(input: RequestDecisionInput, addresseeId: Id | null): Promise<Id> {
    const { asker } = input;
    if (asker.kind === 'agent') {
      if (addresseeId && addresseeId !== asker.onBehalfOf) throw badRequest('Ask a question for someone other than the person you work for in a channel conversation');
      const dm = await this.#chat.ensureDirectChannel({
        orgId: input.orgId,
        members: [
          { kind: 'agent', id: asker.id },
          { kind: 'user', id: asker.onBehalfOf },
        ],
        createdBy: asker.onBehalfOf,
      });
      return dm.channelId;
    }
    if (!addresseeId || addresseeId === asker.id) throw badRequest('Give a channel (--channel) or a person (--to) the question should go to, or bind the token to a channel');
    const dm = await this.#chat.ensureDirectChannel({
      orgId: input.orgId,
      members: [
        { kind: 'user', id: asker.id },
        { kind: 'user', id: addresseeId },
      ],
      createdBy: asker.id,
    });
    return dm.channelId;
  }

  /** "channel" in a 1:1 DM means its other person. */
  async #dmPerson(channel: ChannelRow, askerUserId: Id, askerKind: 'agent' | 'user'): Promise<{ id: Id; name: string } | null> {
    if (channel.kind !== 'dm') return null;
    const people = (await this.#chat.getChannelUserIds(channel.id)).filter((id) => askerKind === 'agent' || id !== askerUserId);
    if (people.length !== 1) return null;
    const id = people[0]!;
    return { id, name: (await this.#chat.nameResolver(channel.orgId, [{ kind: 'user', id }]))({ kind: 'user', id }) };
  }

  async #toDecision(row: DecisionRow): Promise<Decision> {
    const people = [row.addressedTo, row.answeredBy, row.askedByKind === 'user' ? row.askedById : null].filter((x): x is Id => Boolean(x));
    const name = await this.#chat.nameResolver(row.orgId, [
      ...people.map((id) => ({ kind: 'user' as const, id })),
      ...(row.askedByKind === 'agent' ? [{ kind: 'agent' as const, id: row.askedById }] : []),
    ]);
    const option = row.answerKey ? row.options.find((o) => o.key === row.answerKey) : undefined;
    return {
      id: row.id,
      orgId: row.orgId,
      status: row.status,
      question: row.question,
      options: row.options,
      allowFreeText: row.allowFreeText,
      context: row.context,
      channelId: row.channelId,
      messageId: row.messageId,
      link: row.messageId ? messageLink({ id: row.messageId, channelId: row.channelId, threadId: row.threadId, conversationId: row.conversationId }) : null,
      addressedTo: row.addressedTo ? { id: row.addressedTo, name: name({ kind: 'user', id: row.addressedTo }) } : null,
      askedBy: { kind: row.askedByKind, id: row.askedById, name: name({ kind: row.askedByKind, id: row.askedById }) },
      via: row.askedByKind === 'agent' ? 'agent' : 'token',
      expiresAt: new Date(row.expiresAt).toISOString(),
      createdAt: new Date(row.createdAt).toISOString(),
      answer:
        row.status === 'answered' && row.answeredBy && row.answeredAt
          ? {
              key: row.answerKey,
              label: option?.label ?? null,
              text: row.answerText,
              answeredBy: { id: row.answeredBy, name: name({ kind: 'user', id: row.answeredBy }) },
              answeredAt: new Date(row.answeredAt).toISOString(),
            }
          : null,
    };
  }
}
