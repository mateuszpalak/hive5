import { CHOICE_KEYS, choicesExpired, messageChoices, type ChoiceKey, type Id, type Message, type MessageChoices } from '@hive/contracts';
import { chatMessages } from './messages';

/** Why a choice card does not take answers from this person (null = it does). */
export type ChoiceLock = 'answered' | 'cancelled' | 'expired' | 'not_addressed' | 'no_write' | null;

/**
 * The card of a message: an agent's `ask_choices`, or a decision request (PLQ-432 — also asked by a
 * person's script, so its author may be a user; the server sets both `decisionId` and the card).
 */
export function cardChoices(m: Pick<Message, 'author' | 'metadata'>): MessageChoices | null {
  const choices = messageChoices(m.metadata);
  if (!choices) return null;
  if (m.author.kind === 'agent') return choices;
  return choices.decision && m.metadata?.['decisionId'] === choices.decision.id ? choices : null;
}

export function choiceLock(choices: MessageChoices, me: Id, canWrite: boolean, now: Date = new Date()): ChoiceLock {
  if (choices.answer) return 'answered';
  if (choices.decision?.cancelled) return 'cancelled';
  if (choicesExpired(choices, now)) return 'expired';
  if (choices.addressedTo && choices.addressedTo !== me) return 'not_addressed';
  if (!canWrite) return 'no_write';
  return null;
}

/** The option key a plain letter press stands for (a–f, no modifiers), when the card has it. */
export function choiceKeyFromEvent(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey'>, choices: Pick<MessageChoices, 'options'>): ChoiceKey | null {
  if (e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return null;
  const key = e.key.toUpperCase() as ChoiceKey;
  if (!CHOICE_KEYS.includes(key)) return null;
  return choices.options.some((o) => o.key === key) ? key : null;
}

/** Toggle a key in a multi-select, keeping A–F order. */
export function toggleChoice(picked: readonly ChoiceKey[], key: ChoiceKey): ChoiceKey[] {
  const next = picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key];
  return next.sort((a, b) => CHOICE_KEYS.indexOf(a) - CHOICE_KEYS.indexOf(b));
}

/**
 * Global letter shortcut: only for the open card that is the last message of the main timeline,
 * and never while the person types (composer, inputs) or a dialog / menu is open.
 */
export function isLastInTimeline(row: Element | null): boolean {
  const log = row?.closest('[role="log"]');
  if (!row || !log) return false;
  const rows = log.querySelectorAll('[data-message-id]');
  return rows[rows.length - 1] === row;
}

/** "in 40 min" / "in 3 h" / "in 2 days": time left on a card with an expiry. */
export function expiresInLabel(expiresAt: string, now: Date = new Date()): string {
  const min = Math.max(1, Math.ceil((new Date(expiresAt).getTime() - now.getTime()) / 60_000));
  const { t } = chatMessages;
  if (min < 60) return t('expires.minutes', { count: min });
  const h = Math.round(min / 60);
  if (h < 48) return t('expires.hours', { count: h });
  return t('expires.days', { count: Math.round(h / 24) });
}
