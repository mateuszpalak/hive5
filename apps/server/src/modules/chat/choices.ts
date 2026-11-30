import { CHOICE_KEYS, choiceAnswerText, choicesExpired, messageChoices, type ChoiceAnswer, type ChoiceAnswerRef, type ChoiceKey, type Id, type MessageChoices } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound } from '../../sdk.ts';
import type { Chat, ChatMessage } from './service.ts';

/**
 * Choice cards (hive tool `ask_choices`): the card is `metadata.choices` of the agent's message.
 * Answering claims the card atomically (first answer wins), then posts the person's reply as a
 * normal message with `metadata.choiceAnswer` — the chat agent runner treats it as addressed to
 * the asking agent, so its next turn runs on the answering person's limit (PLQ-414 `caller`).
 */
export class ChatChoices {
  readonly #ctx: ModuleContext;
  readonly #chat: Chat;

  constructor(ctx: ModuleContext, chat: Chat) {
    this.#ctx = ctx;
    this.#chat = chat;
  }

  async answer(userId: Id, messageId: Id, input: { keys: ChoiceKey[]; other?: string | undefined }): Promise<{ card: ChatMessage; reply: ChatMessage | null }> {
    const card = await this.#chat.getMessage(messageId);
    if (!card || card.deletedAt) throw notFound('Message not found');
    const access = await this.#chat.requireRead(userId, card.channelId);
    if (!access.canWrite) throw forbidden(access.channel.archivedAt ? 'The channel is archived' : 'You cannot write in this conversation');
    const choices = messageChoices(card.metadata);
    // PLQ-432: a decision request may be asked by a person's script (user author); the server set both
    const decisionCard = Boolean(choices?.decision) && card.metadata['decisionId'] === choices?.decision?.id;
    if (!choices || (card.author.kind !== 'agent' && !decisionCard)) throw badRequest('This message is not a choice card');
    if (choices.addressedTo && choices.addressedTo !== userId) throw forbidden('This question is addressed to another person');

    const keys = [...new Set(input.keys)].sort((a, b) => CHOICE_KEYS.indexOf(a) - CHOICE_KEYS.indexOf(b));
    const other = input.other?.trim() || undefined;
    if (decisionCard) {
      // the decision's own row decides who was first (and says who answered)
      validateAnswer(choices, keys, other);
      return { card: await this.#chat.decisions.answerCard(userId, card, choices, keys, other), reply: null };
    }
    if (choices.answer) throw conflict('This question was already answered');
    if (choicesExpired(choices)) throw conflict('The time to answer is over');
    validateAnswer(choices, keys, other);

    const answer: ChoiceAnswer = { userId, keys, ...(other ? { other } : {}), answeredAt: new Date().toISOString() };
    // first answer wins — the claim is a single conditional update
    const claimed = await this.#chat.db<{ id: Id }[]>`
      UPDATE chat_messages SET metadata = jsonb_set(metadata, '{choices,answer}', ${this.#chat.db.json(answer as never)})
      WHERE id = ${messageId} AND deleted_at IS NULL AND NOT (metadata->'choices' ? 'answer')
      RETURNING id`;
    if (claimed.length === 0) throw conflict('This question was already answered');

    let reply: ChatMessage;
    try {
      const ref: ChoiceAnswerRef = { messageId, agentId: card.author.id!, keys };
      reply = await this.#chat.createMessage({
        channelId: card.channelId,
        author: { kind: 'user', id: userId },
        body: choiceAnswerText(choices, keys, other),
        threadId: card.threadId,
        conversationId: card.conversationId ?? null,
        metadata: { choiceAnswer: ref as never },
      });
    } catch (err) {
      // the reply could not be posted (e.g. the tab was archived) — the card stays open
      await this.#chat.db`UPDATE chat_messages SET metadata = metadata #- '{choices,answer}' WHERE id = ${messageId}`;
      throw err;
    }
    await this.#chat.db`
      UPDATE chat_messages SET metadata = jsonb_set(metadata, '{choices,answer,messageId}', to_jsonb(${reply.id}::text))
      WHERE id = ${messageId}`;
    const updated = (await this.#chat.getMessage(messageId))!;
    await this.#ctx.bus.emit('chat.message.updated', { message: updated }, { audience: this.#chat.audience(access.channel) });
    await this.#ctx.bus.emit('inbox.changed', { userId }, { audience: { users: [userId] } });
    await this.#ctx.audit({
      orgId: access.channel.orgId,
      actor: { kind: 'user', id: userId },
      action: 'chat.choice.answer',
      target: `message:${messageId}`,
      data: { keys, other: Boolean(other) },
    });
    return { card: updated, reply };
  }
}

function validateAnswer(choices: MessageChoices, keys: ChoiceKey[], other: string | undefined): void {
  const known = new Set(choices.options.map((o) => o.key));
  if (keys.some((k) => !known.has(k))) throw badRequest('Unknown option');
  if (other && !choices.allowOther) throw badRequest('This question does not accept a custom answer');
  if (keys.length === 0 && !other) throw badRequest('Choose an answer');
  if (!choices.multiple && keys.length + (other ? 1 : 0) > 1) throw badRequest('Choose one answer');
}
