import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';
import type { DiffLineRange, ResultFileDiff, ResultPerson } from './result-review.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

/**
 * PLQ-431 — line comments on an agent's changes, sent to the agent from the composer.
 *
 * A person selects lines in a diff (a result version of a review, or the live changes of a run's
 * worktree) and writes a comment. „Wyślij agentowi” puts it into the composer as a token (a
 * **draft**, visible only to its author); the composer sends every token in it together with the
 * person's text as one message to the agent: the next turn on a review („Popraw”: same session,
 * paid by the sender, acceptance withdrawn — D28), a steer of a run in progress when that run takes
 * steers, or a chat message in the agent's conversation. Sent comments stay on the version (or
 * run) they were written on and become **outdated** when the lines changed afterwards.
 */

export const DIFF_COMMENT_STATES = ['draft', 'sent'] as const;
export type DiffCommentState = (typeof DIFF_COMMENT_STATES)[number];

/** how a sent comment reached the agent */
export const DIFF_COMMENT_SENT_VIA = ['turn', 'steer', 'chat'] as const;
export type DiffCommentSentVia = (typeof DIFF_COMMENT_SENT_VIA)[number];

export const DIFF_COMMENT_SENT_LABELS = {
  turn: 'wysłany jako kolejna tura',
  steer: 'wysłany w trakcie pracy',
  chat: 'wysłany w czacie',
} as const satisfies Record<DiffCommentSentVia, string>;

export interface DiffComment extends DiffLineRange {
  id: Id;
  /** the run on whose page (worktree) or version the comment was written */
  runId: Id;
  reviewId: Id | null;
  /** the result version it was written on; null = the live changes of the run's worktree */
  version: number | null;
  /** the lines as they were when the comment was written (bounded) */
  quote: string;
  body: string;
  author: ResultPerson;
  state: DiffCommentState;
  sentAt: IsoDate | null;
  sentVia: DiffCommentSentVia | null;
  /** the agent run the comment went to (a turn or the steered run) */
  sentRunId: Id | null;
  /** the commented lines changed since (in the latest version / the worktree now) */
  outdated: boolean;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

/** The live changes of a run's worktree against the base of its review (or the start of its turn). */
export interface RunWorktree {
  runId: Id;
  /** false: nothing to show — `reason` says why */
  available: boolean;
  reason: string | null;
  /** what the changes are compared with */
  base: 'review' | 'turn' | 'head' | null;
  /** the open review of the worktree and its latest version (send goes to its next turn) */
  reviewId: Id | null;
  latestVersion: number | null;
  files: ResultFileDiff[];
  truncated: boolean;
  checkedAt: IsoDate;
}

export const MAX_COMMENT_BODY = 10_000;
export const MAX_COMMENTS_PER_SEND = 50;
/** lines of code quoted per comment (prompt and storage) */
export const MAX_QUOTE_LINES = 60;
export const MAX_QUOTE_CHARS = 6_000;

const lineNo = z.number().int().min(1).max(10_000_000);
const anchorFields = {
  path: z.string().min(1).max(4096),
  side: z.enum(['old', 'new']),
  start: lineNo,
  end: lineNo,
};
const bodyField = z.string().trim().min(1, 'Napisz komentarz').max(MAX_COMMENT_BODY);
const endAfterStart = (v: { start: number; end: number }) => v.end >= v.start;

export const createReviewCommentSchema = z.object({ version: z.number().int().min(1).max(10_000), ...anchorFields, body: bodyField }).refine(endAfterStart, 'Zakres linii jest odwrócony');
export const createRunCommentSchema = z.object({ ...anchorFields, body: bodyField }).refine(endAfterStart, 'Zakres linii jest odwrócony');
export const updateDiffCommentSchema = z.object({ body: bodyField });
const commentIds = z.array(z.string().uuid()).max(MAX_COMMENTS_PER_SEND);
/** the worktree panel's composer: the run's next turn, or a steer while it works */
export const sendRunCommentsSchema = z
  .object({ commentIds, text: z.string().trim().max(20_000).default(''), requestId: z.string().uuid().optional() })
  .refine((v) => v.commentIds.length > 0 || v.text.length > 0, 'Dodaj komentarz albo napisz wiadomość');
/** the chat composer sent the tokens itself: record the comments as sent */
export const markCommentsSentSchema = z.object({ commentIds: commentIds.min(1), chatMessageId: z.string().uuid() });

/** `src/pay.ts:10–12` */
export function commentLocation(c: Pick<DiffLineRange, 'path' | 'start' | 'end'>): string {
  return c.start === c.end ? `${c.path}:${c.start}` : `${c.path}:${c.start}–${c.end}`;
}

/** Cut a quote to `MAX_QUOTE_LINES` / `MAX_QUOTE_CHARS`, saying so. */
export function boundQuote(lines: readonly string[]): string {
  const kept = lines.slice(0, MAX_QUOTE_LINES);
  let text = kept.join('\n');
  let cut = kept.length < lines.length;
  if (text.length > MAX_QUOTE_CHARS) {
    text = text.slice(0, MAX_QUOTE_CHARS);
    cut = true;
  }
  return cut ? `${text}\n… (obcięto)` : text;
}

function fence(code: string): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

type PromptComment = Pick<DiffComment, 'path' | 'side' | 'start' | 'end' | 'quote' | 'body' | 'version' | 'outdated'>;

/** One comment as the agent reads it: location, the quoted code, the comment. */
export function formatDiffComment(c: PromptComment, n?: number): string {
  const where = `\`${commentLocation(c)}\`${c.side === 'old' ? ' (usunięte linie, stan sprzed zmian)' : ''}${c.version !== null ? ` · v${c.version}` : ''}${c.outdated ? ' · te linie zmieniły się od tego czasu' : ''}`;
  const f = fence(c.quote);
  return [`${n !== undefined ? `${n}. ` : ''}${where}`, f, c.quote, f, c.body].join('\n');
}

/**
 * The message the agent gets from the composer: the person's text, then every comment
 * (`file:lines`, the quoted code, the comment). Used for review turns, steers and chat tokens.
 */
export function diffCommentsMessage(text: string, comments: readonly PromptComment[]): string {
  const parts: string[] = [];
  if (text.trim()) parts.push(text.trim());
  if (comments.length)
    parts.push(
      [
        comments.length === 1 ? 'Komentarz do linii kodu:' : `Komentarze do linii kodu (${comments.length}):`,
        '',
        comments.map((c, i) => formatDiffComment(c, comments.length > 1 ? i + 1 : undefined)).join('\n\n'),
      ].join('\n'),
    );
  return parts.join('\n\n');
}

// ---- response schemas ------------------------------------------------------------------------------

const personSchema = z.looseObject({ id: idSchema, name: z.string().max(500).nullable() });

export const diffCommentSchema = conforms<DiffComment>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    reviewId: idSchema.nullable(),
    version: z.number().int().nullable(),
    path: z.string().max(4096),
    /** unknown side → new */
    side: tolerantEnum(['old', 'new'], 'new'),
    start: z.number().int(),
    end: z.number().int(),
    quote: z.string().max(MAX_QUOTE_CHARS + 100),
    body: z.string().max(MAX_COMMENT_BODY),
    author: personSchema,
    /** unknown state → sent (not editable) */
    state: tolerantEnum(DIFF_COMMENT_STATES, 'sent'),
    sentAt: isoDateSchema.nullable(),
    sentVia: tolerantEnum(DIFF_COMMENT_SENT_VIA, null).nullable(),
    sentRunId: idSchema.nullable(),
    outdated: z.boolean(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  }),
);

/** GET /api/agents/reviews/:id/comments, GET /api/agents/runs/:runId/comments */
export const diffCommentsResponseSchema = z.looseObject({ comments: z.array(diffCommentSchema).max(2000) });
/** POST …/comments, PATCH /api/agents/diff-comments/:id */
export const diffCommentResponseSchema = z.looseObject({ comment: diffCommentSchema });
/** POST /api/agents/runs/:runId/comments/send */
export const sendCommentsResponseSchema = z.looseObject({
  /** turn = a new run (the next turn), steer = delivered to the run in progress */
  mode: tolerantEnum(['turn', 'steer'], 'turn'),
  runId: idSchema,
  comments: z.array(diffCommentSchema).max(MAX_COMMENTS_PER_SEND),
});

const fileDiffSchema = z.looseObject({
  path: z.string().max(4096),
  oldPath: z.string().max(4096).nullable(),
  change: tolerantEnum(['added', 'modified', 'deleted', 'renamed'], 'modified'),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  binary: z.boolean(),
  hunks: z.array(
    z.looseObject({
      header: z.string().max(4096),
      oldStart: z.number().int(),
      newStart: z.number().int(),
      lines: z.array(z.looseObject({ kind: tolerantEnum(['context', 'add', 'del'], 'context'), oldNo: z.number().int().nullable(), newNo: z.number().int().nullable(), text: z.string() })),
    }),
  ),
  tooLarge: z.boolean(),
});

export const runWorktreeSchema = conforms<RunWorktree>()(
  z.looseObject({
    runId: idSchema,
    available: z.boolean(),
    reason: z.string().max(1000).nullable(),
    base: tolerantEnum(['review', 'turn', 'head'], null).nullable(),
    reviewId: idSchema.nullable(),
    latestVersion: z.number().int().nullable(),
    files: z.array(fileDiffSchema).max(1000),
    truncated: z.boolean(),
    checkedAt: isoDateSchema,
  }),
);
/** GET /api/agents/runs/:runId/worktree */
export const runWorktreeResponseSchema = z.looseObject({ worktree: runWorktreeSchema });
/** POST /api/agents/diff-comments/sent */
export const markCommentsSentResponseSchema = z.looseObject({ ok: z.boolean() });
