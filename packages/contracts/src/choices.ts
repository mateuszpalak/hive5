import { z } from 'zod';
import type { Id } from './primitives.ts';

export const CHOICE_KEYS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
export type ChoiceKey = (typeof CHOICE_KEYS)[number];
export const MAX_CHOICE_OPTIONS = CHOICE_KEYS.length;
export const MAX_CHOICE_EXPIRY_MINUTES = 7 * 24 * 60;

export const choiceOptionSchema = z.object({
  key: z.enum(CHOICE_KEYS),
  label: z.string().min(1).max(120),
  description: z.string().max(300).optional(),
  recommended: z.boolean().optional(),
});
export type ChoiceOption = z.infer<typeof choiceOptionSchema>;

export const choiceAnswerSchema = z.object({
  userId: z.string(),
  keys: z.array(z.enum(CHOICE_KEYS)).max(MAX_CHOICE_OPTIONS),
  other: z.string().max(2000).optional(),
  messageId: z.string().optional(),
  answeredAt: z.string(),
});
export type ChoiceAnswer = z.infer<typeof choiceAnswerSchema>;

export const messageChoicesSchema = z.object({
  question: z.string().min(1).max(500),
  options: z.array(choiceOptionSchema).min(2).max(MAX_CHOICE_OPTIONS),
  allowOther: z.boolean(),
  multiple: z.boolean(),
  agentId: z.string().nullable(),
  addressedTo: z.string().nullable(),
  expiresAt: z.string().nullable(),
  answer: choiceAnswerSchema.optional(),
  decision: z
    .object({
      id: z.string(),
      via: z.enum(['agent', 'token']),
      context: z.string().max(4000).optional(),
      tokenName: z.string().max(80).optional(),
      cancelled: z.boolean().optional(),
    })
    .optional(),
});
export type MessageChoices = z.infer<typeof messageChoicesSchema>;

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
  .refine((b) => b.keys.length > 0 || Boolean(b.other), { message: 'Pick an answer' });
export type AnswerChoiceBody = z.input<typeof answerChoiceBodySchema>;

export function messageChoices(metadata: Record<string, unknown> | null | undefined): MessageChoices | null {
  const parsed = messageChoicesSchema.safeParse(metadata?.['choices']);
  return parsed.success ? parsed.data : null;
}

export function choicesExpired(choices: Pick<MessageChoices, 'expiresAt'>, now: Date = new Date()): boolean {
  return choices.expiresAt !== null && new Date(choices.expiresAt).getTime() <= now.getTime();
}

export function choiceAnswerText(choices: Pick<MessageChoices, 'options'>, keys: readonly ChoiceKey[], other?: string): string {
  const lines = keys.map((k) => {
    const o = choices.options.find((x) => x.key === k);
    return o ? `${k}. ${o.label}` : k;
  });
  if (other) lines.push(keys.length ? `Other answer: ${other}` : other);
  return lines.length > 1 ? lines.map((l) => `- ${l}`).join('\n') : (lines[0] ?? '');
}

export function choicesFallbackText(question: string, options: readonly ChoiceOption[], allowOther: boolean): string {
  return [question, '', ...options.map((o) => `- **${o.key}.** ${o.label}${o.description ? `: ${o.description}` : ''}`), ...(allowOther ? ['', '_You can also answer in your own words._'] : [])].join(
    '\n',
  );
}
