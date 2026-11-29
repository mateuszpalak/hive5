import { z } from 'zod';
import { CHOICE_KEYS, MAX_CHOICE_OPTIONS, choiceOptionSchema, type ChoiceKey, type ChoiceOption } from './choices.ts';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-432 — decision requests: any agent (hive tool `request_decision`) or script (`hive ask`) asks
 * a person a structured question and waits for the answer. A decision is a row of
 * `chat_decisions` plus a choice card (`metadata.choices` with `decision`) in a conversation, so
 * it is answered where choice cards are answered: the chat, the Notice Island, Skrzynka. The first
 * answer wins (one conditional update); later answers get 409 with who answered.
 *
 * Scripts authenticate with a decision token (`hive_dec_…`, Ustawienia → Tokeny API): its only
 * scope is `decisions:ask` (create decisions and read the ones it created), optionally bound to one
 * channel. It never works as a session or a personal API token.
 */

export const DECISION_TOKEN_PREFIX = 'hive_dec_';
export const DECISION_SCOPES = ['decisions:ask'] as const;
export type DecisionScope = (typeof DECISION_SCOPES)[number];

export const MIN_DECISION_TIMEOUT_SECONDS = 10;
/** the card may wait up to a week (like `ask_choices`) */
export const MAX_DECISION_TIMEOUT_SECONDS = 7 * 24 * 3600;
/** an agent's tool call waits 30 min unless it says otherwise, at most a day */
export const DEFAULT_AGENT_DECISION_TIMEOUT_SECONDS = 30 * 60;
export const MAX_AGENT_DECISION_TIMEOUT_SECONDS = 24 * 3600;
/** `hive ask` without `--timeout` */
export const DEFAULT_SCRIPT_DECISION_TIMEOUT_SECONDS = 60 * 60;
/** one long-poll of `GET /api/chat/decisions/:id?wait=` holds at most this long */
export const MAX_DECISION_POLL_SECONDS = 25;
export const MAX_DECISION_CONTEXT = 4000;
export const MAX_DECISION_TOKEN_DAYS = 365;
export const DEFAULT_DECISION_TOKEN_DAYS = 90;

/** a question without options is a yes / no question */
export const DEFAULT_DECISION_OPTIONS: readonly DecisionOptionInput[] = [{ label: 'Tak' }, { label: 'Nie' }];

export const DECISION_STATUSES = ['pending', 'answered', 'expired', 'cancelled'] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

export const decisionOptionInputSchema = z.object({
  label: z.string().trim().min(1).max(120),
  description: z.string().trim().max(300).optional(),
  recommended: z.boolean().optional(),
});
export type DecisionOptionInput = z.infer<typeof decisionOptionInputSchema>;

/** `POST /api/chat/decisions` (decision token) */
export const createDecisionBodySchema = z
  .object({
    question: z.string().trim().min(1).max(500),
    options: z.array(decisionOptionInputSchema).max(MAX_CHOICE_OPTIONS).default([]),
    allowFreeText: z.boolean().default(false),
    /** `@handle`, e-mail, user id or name; absent / `channel` = anyone who may write in the channel */
    to: z.string().trim().min(1).max(200).optional(),
    /** channel id, `#name` or name; absent = the token's channel, else a DM with `to` */
    channel: z.string().trim().min(1).max(120).optional(),
    timeoutSeconds: z.number().int().min(MIN_DECISION_TIMEOUT_SECONDS).max(MAX_DECISION_TIMEOUT_SECONDS).optional(),
    expiresAt: z.iso.datetime({ offset: true }).optional(),
    /** markdown shown under the question */
    context: z.string().max(MAX_DECISION_CONTEXT).optional(),
    /** idempotency key: the same key from the same person returns the existing decision */
    key: z.string().trim().min(1).max(120).optional(),
  })
  .refine((b) => !(b.timeoutSeconds && b.expiresAt), { message: 'Podaj albo timeoutSeconds, albo expiresAt' })
  .refine((b) => b.options.length !== 1, { message: 'Podaj co najmniej dwie opcje albo żadnej (wtedy: Tak / Nie)' });
export type CreateDecisionBody = z.input<typeof createDecisionBodySchema>;

export const decisionPersonSchema = z.object({ id: z.string(), name: z.string() });
export type DecisionPerson = z.infer<typeof decisionPersonSchema>;

export const decisionAnswerSchema = z.object({
  /** the picked option (null: only free text) */
  key: z.enum(CHOICE_KEYS).nullable(),
  label: z.string().nullable(),
  text: z.string().nullable(),
  answeredBy: decisionPersonSchema,
  answeredAt: z.string(),
});
export type DecisionAnswer = z.infer<typeof decisionAnswerSchema>;

/** A decision on the wire (`/api/chat/decisions`, `chat.decision.changed`); parsed by `hive ask`. */
export const decisionSchema = z.object({
  id: z.string(),
  orgId: z.string(),
  status: z.enum(DECISION_STATUSES),
  question: z.string(),
  options: z.array(choiceOptionSchema),
  allowFreeText: z.boolean(),
  context: z.string().nullable(),
  channelId: z.string(),
  messageId: z.string().nullable(),
  /** in-app link to the card */
  link: z.string().nullable(),
  addressedTo: decisionPersonSchema.nullable(),
  askedBy: z.object({ kind: z.enum(['agent', 'user']), id: z.string(), name: z.string() }),
  via: z.enum(['agent', 'token']),
  expiresAt: z.string(),
  createdAt: z.string(),
  answer: decisionAnswerSchema.nullable(),
});
export type Decision = z.infer<typeof decisionSchema>;

/** What `request_decision` and `hive ask --json` return (snake_case: read by agents and scripts). */
export type DecisionOutcome =
  | { status: 'answered'; decision_id: Id; choice: string | null; key: ChoiceKey | null; text: string | null; answered_by: DecisionPerson; answered_at: IsoDate }
  | { status: 'timed_out'; decision_id: Id; expires_at: IsoDate }
  | { status: 'cancelled'; decision_id: Id }
  | { status: 'pending'; decision_id: Id; expires_at: IsoDate; link: string | null };

export function decisionOutcome(d: Decision): DecisionOutcome {
  switch (d.status) {
    case 'answered':
      return d.answer
        ? { status: 'answered', decision_id: d.id, choice: d.answer.label, key: d.answer.key, text: d.answer.text, answered_by: d.answer.answeredBy, answered_at: d.answer.answeredAt }
        : { status: 'cancelled', decision_id: d.id };
    case 'expired':
      return { status: 'timed_out', decision_id: d.id, expires_at: d.expiresAt };
    case 'cancelled':
      return { status: 'cancelled', decision_id: d.id };
    case 'pending':
      return { status: 'pending', decision_id: d.id, expires_at: d.expiresAt, link: d.link };
  }
}

/** Lettered card options (A–F) from the asker's list. */
export function decisionChoiceOptions(options: readonly DecisionOptionInput[]): ChoiceOption[] {
  const list = options.length ? options : DEFAULT_DECISION_OPTIONS;
  return list.slice(0, MAX_CHOICE_OPTIONS).map((o, i) => ({
    key: CHOICE_KEYS[i]!,
    label: o.label,
    ...(o.description ? { description: o.description } : {}),
    ...(o.recommended ? { recommended: true } : {}),
  }));
}

const DURATION_UNITS = { s: 1, m: 60, h: 3600, d: 86400 } as const satisfies Record<string, number>;

/** `90`, `30s`, `10m`, `2h`, `1d` → seconds (null when it isn't a duration). */
export function parseDurationSeconds(value: string): number | null {
  const m = /^(\d{1,7})\s*([smhd]?)$/i.exec(value.trim());
  if (!m) return null;
  const unit = (m[2] || 's').toLowerCase() as keyof typeof DURATION_UNITS;
  const seconds = Number(m[1]) * DURATION_UNITS[unit];
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

// ---- decision tokens (Ustawienia → Tokeny API) ----------------------------------------------------

export const createDecisionTokenBodySchema = z.object({
  name: z.string().trim().min(1).max(80),
  channelId: z.uuid().nullable().optional(),
  expiresInDays: z.number().int().min(1).max(MAX_DECISION_TOKEN_DAYS).default(DEFAULT_DECISION_TOKEN_DAYS),
});
export type CreateDecisionTokenBody = z.input<typeof createDecisionTokenBodySchema>;

export interface DecisionTokenInfo {
  id: Id;
  name: string;
  scopes: DecisionScope[];
  channelId: Id | null;
  channelName: string | null;
  createdAt: IsoDate;
  lastUsedAt: IsoDate | null;
  expiresAt: IsoDate;
}

// ---- the chat service part (`ctx.services.chat.decisions`) ----------------------------------------

export type DecisionAsker = { kind: 'agent'; id: Id; onBehalfOf: Id; runId: Id | null } | { kind: 'user'; id: Id; tokenId: Id | null; tokenChannelId?: Id | null };

export interface RequestDecisionInput {
  orgId: Id;
  asker: DecisionAsker;
  /** null: a DM (agent ↔ the person it works for / the addressee; person ↔ the addressee) */
  channelId: Id | null;
  threadId?: Id | null;
  conversationId?: Id | null;
  /** `@handle`, e-mail, id, name; null / `channel` = anyone who may write (a 1:1 DM: its person) */
  addressee: string | null;
  question: string;
  options: readonly DecisionOptionInput[];
  allowFreeText: boolean;
  context?: string | null;
  expiresAt: Date;
  key?: string | null;
}

export interface ChatDecisionsService {
  request(input: RequestDecisionInput): Promise<Decision>;
  get(decisionId: Id): Promise<Decision | null>;
  /** resolves when the decision is not pending anymore, or with the pending decision after `timeoutMs` */
  wait(decisionId: Id, opts: { timeoutMs: number; signal?: AbortSignal }): Promise<Decision>;
  /** the asker gave up (run cancelled): the card stops taking answers */
  cancel(decisionId: Id): Promise<void>;
}
