import { z } from 'zod';
import type { Id } from './domain.ts';

/**
 * Choice cards (chat): an agent ends its turn with a question and up to six lettered options
 * (hive tool `ask_choices`). The card lives in `message.metadata.choices` of the agent's message;
 * a person answers with `POST /api/chat/messages/:id/choice`, which posts their reply as a normal
 * message (`metadata.choiceAnswer`) — that reply starts the agent's next turn on the answering
 * person's limit, like any reply. The first answer wins; the card then shows it read-only.
 */

export const CHOICE_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];
export const MAX_CHOICE_OPTIONS = CHOICE_KEYS.length;
export const MAX_CHOICE_EXPIRY_MINUTES = 7 * 24 * 60;

export const choiceOptionSchema = z.object({
  key: z.enum(CHOICE_KEYS),
  label: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
  /** PLQ-432: the asker's recommendation (a chip on the option, never preselected) */
  recommended: z.boolean().optional(),
});
export type ChoiceOption = z.infer<typeof choiceOptionSchema>;

export const choiceAnswerSchema = z.object({
  userId: z.string(),
  keys: z.array(z.enum(CHOICE_KEYS)).max(MAX_CHOICE_OPTIONS),
  /** „Inna odpowiedź…” — free text */
  other: z.string().max(2000).optional(),
  /** the person's reply message (absent for a moment while it is being posted) */
  messageId: z.string().optional(),
  answeredAt: z.string(),
});
export type ChoiceAnswer = z.infer<typeof choiceAnswerSchema>;

export const messageChoicesSchema = z.object({
  question: z.string().min(1).max(500),
  options: z.array(choiceOptionSchema).min(2).max(MAX_CHOICE_OPTIONS),
  /** offer „Inna odpowiedź…” (free text) */
  allowOther: z.boolean(),
  /** several options may be picked (checkboxes + „Wyślij”) */
  multiple: z.boolean(),
  /** the agent asking — its next turn is started by the answer (null: a decision a person's script asked) */
  agentId: z.string().nullable(),
  /** only this person may answer; null = anyone who may write in the conversation */
  addressedTo: z.string().nullable(),
  expiresAt: z.string().nullable(),
  answer: choiceAnswerSchema.optional(),
  /**
   * PLQ-432: the card of a decision request (`request_decision`, `hive ask`). The answer resolves the
   * decision instead of starting an agent turn — no reply message is posted.
   */
  decision: z
    .object({
      id: z.string(),
      via: z.enum(['agent', 'token']),
      context: z.string().max(4000).optional(),
      /** the decision token's name („CI – deploy”) when a script asked */
      tokenName: z.string().max(80).optional(),
      cancelled: z.boolean().optional(),
    })
    .optional(),
});
export type MessageChoices = z.infer<typeof messageChoicesSchema>;

/** `metadata.choiceAnswer` of the person's reply */
export interface ChoiceAnswerRef {
  messageId: Id;
  agentId: Id;
  keys: ChoiceKey[];
}

export const answerChoiceBodySchema = z
  .object({
    keys: z.array(z.enum(CHOICE_KEYS)).max(MAX_CHOICE_OPTIONS).default([]),
    other: z.string().trim().max(2000).optional(),
  })
  .refine((b) => b.keys.length > 0 || Boolean(b.other), { message: 'Wybierz odpowiedź' });
export type AnswerChoiceBody = z.input<typeof answerChoiceBodySchema>;

/** The card of a message, or null when it has none / it is malformed. */
export function messageChoices(metadata: Record<string, unknown> | null | undefined): MessageChoices | null {
  const parsed = messageChoicesSchema.safeParse(metadata?.['choices']);
  return parsed.success ? parsed.data : null;
}

export function choicesExpired(choices: Pick<MessageChoices, 'expiresAt'>, now: Date = new Date()): boolean {
  return choices.expiresAt !== null && new Date(choices.expiresAt).getTime() <= now.getTime();
}

/** Text of the person's reply: what the agent (and the transcript) reads. */
export function choiceAnswerText(choices: Pick<MessageChoices, 'options'>, keys: readonly ChoiceKey[], other?: string): string {
  const lines = keys.map((k) => {
    const o = choices.options.find((x) => x.key === k);
    return o ? `${k}. ${o.label}` : k;
  });
  if (other) lines.push(keys.length ? `Inna odpowiedź: ${other}` : other);
  // several picks read as a list (a lone newline would join them in markdown)
  return lines.length > 1 ? lines.map((l) => `- ${l}`).join('\n') : (lines[0] ?? '');
}

/** Plain-text fallback body of a card message (transcripts, search, notifications, old clients). */
export function choicesFallbackText(question: string, options: readonly ChoiceOption[], allowOther: boolean): string {
  return [
    question,
    '',
    ...options.map((o) => `- **${o.key}.** ${o.label}${o.description ? ` — ${o.description}` : ''}`),
    ...(allowOther ? ['', '_Możesz też odpowiedzieć własnymi słowami._'] : []),
  ].join('\n');
}
