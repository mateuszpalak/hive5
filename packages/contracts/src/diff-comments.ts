import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import type { DiffLineRange, ResultFileDiff, ResultPerson } from './result-review.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const DIFF_COMMENT_STATES = ['draft', 'sent'] as const;
export type DiffCommentState = (typeof DIFF_COMMENT_STATES)[number];

export const DIFF_COMMENT_SENT_VIA = ['turn', 'steer', 'chat'] as const;
export type DiffCommentSentVia = (typeof DIFF_COMMENT_SENT_VIA)[number];

export const DIFF_COMMENT_SENT_LABELS = {
  turn: 'sent as the next turn',
  steer: 'sent while working',
  chat: 'sent in the chat',
} as const satisfies Record<DiffCommentSentVia, string>;

export interface DiffComment extends DiffLineRange {
  id: Id;
  runId: Id;
  reviewId: Id | null;
  version: number | null;
  quote: string;
  body: string;
  author: ResultPerson;
  state: DiffCommentState;
  sentAt: IsoDate | null;
  sentVia: DiffCommentSentVia | null;
  sentRunId: Id | null;
  outdated: boolean;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface RunWorktree {
  runId: Id;
  available: boolean;
  reason: string | null;
  base: 'review' | 'turn' | 'head' | null;
  reviewId: Id | null;
  latestVersion: number | null;
  files: ResultFileDiff[];
  truncated: boolean;
  checkedAt: IsoDate;
}

export const MAX_COMMENT_BODY = 10_000;
export const MAX_COMMENTS_PER_SEND = 50;
export const MAX_QUOTE_LINES = 60;
export const MAX_QUOTE_CHARS = 6_000;

const lineNo = z.number().int().min(1).max(10_000_000);
export function isRepoRelativePath(path: string): boolean {
  if (path.startsWith('/') || path.startsWith(':') || path.includes('\0')) return false;
  return !path.split(/[\\/]/).some((segment) => segment === '' || segment === '.' || segment === '..');
}

const anchorFields = {
  path: z.string().min(1).max(4096).refine(isRepoRelativePath, 'The path must be inside the repository'),
  side: z.enum(['old', 'new']),
  start: lineNo,
  end: lineNo,
};
const bodyField = z.string().trim().min(1, 'Write a comment').max(MAX_COMMENT_BODY);
const endAfterStart = (v: { start: number; end: number }) => v.end >= v.start;

export const createReviewCommentSchema = z.object({ version: z.number().int().min(1).max(10_000), ...anchorFields, body: bodyField }).refine(endAfterStart, 'The line range is reversed');
export const createRunCommentSchema = z.object({ ...anchorFields, body: bodyField }).refine(endAfterStart, 'The line range is reversed');
export const updateDiffCommentSchema = z.object({ body: bodyField });
const commentIds = z.array(z.string().uuid()).max(MAX_COMMENTS_PER_SEND);
export const sendRunCommentsSchema = z
  .object({ commentIds, text: z.string().trim().max(20_000).default(''), requestId: z.string().uuid().optional() })
  .refine((v) => v.commentIds.length > 0 || v.text.length > 0, 'Add a comment or write a message');
export const markCommentsSentSchema = z.object({ commentIds: commentIds.min(1), chatMessageId: z.string().uuid() });

export function commentLocation(c: Pick<DiffLineRange, 'path' | 'start' | 'end'>): string {
  return c.start === c.end ? `${c.path}:${c.start}` : `${c.path}:${c.start}–${c.end}`;
}

export function boundQuote(lines: readonly string[]): string {
  const kept = lines.slice(0, MAX_QUOTE_LINES);
  let text = kept.join('\n');
  let cut = kept.length < lines.length;
  if (text.length > MAX_QUOTE_CHARS) {
    text = text.slice(0, MAX_QUOTE_CHARS);
    cut = true;
  }
  return cut ? `${text}\n… (truncated)` : text;
}

function fence(code: string): string {
  const longest = Math.max(2, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  return '`'.repeat(longest + 1);
}

type PromptComment = Pick<DiffComment, 'path' | 'side' | 'start' | 'end' | 'quote' | 'body' | 'version' | 'outdated'>;

export function formatDiffComment(c: PromptComment, n?: number): string {
  const where = `\`${commentLocation(c)}\`${c.side === 'old' ? ' (removed lines, state before the change)' : ''}${c.version !== null ? ` · v${c.version}` : ''}${c.outdated ? ' · these lines have changed since' : ''}`;
  const f = fence(c.quote);
  return [`${n !== undefined ? `${n}. ` : ''}${where}`, f, c.quote, f, c.body].join('\n');
}

export function diffCommentsMessage(text: string, comments: readonly PromptComment[]): string {
  const parts: string[] = [];
  if (text.trim()) parts.push(text.trim());
  if (comments.length)
    parts.push(
      [
        comments.length === 1 ? 'Comment on a line of code:' : `Comments on lines of code (${comments.length}):`,
        '',
        comments.map((c, i) => formatDiffComment(c, comments.length > 1 ? i + 1 : undefined)).join('\n\n'),
      ].join('\n'),
    );
  return parts.join('\n\n');
}

const personSchema = z.looseObject({ id: idSchema, name: z.string().max(500).nullable() });

export const diffCommentSchema = conforms<DiffComment>()(
  z.looseObject({
    id: idSchema,
    runId: idSchema,
    reviewId: idSchema.nullable(),
    version: z.number().int().nullable(),
    path: z.string().max(4096),
    side: tolerantEnum(['old', 'new'], 'new'),
    start: z.number().int(),
    end: z.number().int(),
    quote: z.string().max(MAX_QUOTE_CHARS + 100),
    body: z.string().max(MAX_COMMENT_BODY),
    author: personSchema,
    state: tolerantEnum(DIFF_COMMENT_STATES, 'sent'),
    sentAt: isoDateSchema.nullable(),
    sentVia: tolerantEnum(DIFF_COMMENT_SENT_VIA, null).nullable(),
    sentRunId: idSchema.nullable(),
    outdated: z.boolean(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  }),
);

export const diffCommentsResponseSchema = z.looseObject({ comments: z.array(diffCommentSchema).max(2000) });
export const diffCommentResponseSchema = z.looseObject({ comment: diffCommentSchema });
export const sendCommentsResponseSchema = z.looseObject({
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
export const runWorktreeResponseSchema = z.looseObject({ worktree: runWorktreeSchema });
export const markCommentsSentResponseSchema = z.looseObject({ ok: z.boolean() });
