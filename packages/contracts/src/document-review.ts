import { z } from 'zod';
import type { Id } from './primitives.ts';
import { conforms, idSchema, tolerantEnum } from './wire-schema.ts';

export const GATE_COMMENT_MAX = 40_000;

export interface DocumentQuestionOption {
  text: string;
  suggested: boolean;
}

export interface DocumentQuestion {
  key: string;
  id: string | null;
  text: string;
  why: string | null;
  options: DocumentQuestionOption[];
}

export const DOCUMENT_CHANGE_KINDS = ['added', 'changed', 'removed'] as const;
export type DocumentChangeKind = (typeof DOCUMENT_CHANGE_KINDS)[number];

export interface DocumentChange {
  kind: DocumentChangeKind;
  id: string;
  text: string;
  before: string | null;
}

export interface DocumentReview {
  runId: Id;
  artifactId: Id;
  title: string;
  version: number;
  questions: DocumentQuestion[];
  moreQuestions: number;
  since: { version: number; decision: 'approve' | 'reject'; comment: string | null; changes: DocumentChange[] } | null;
  criteria: { key: string; id: string; text: string; ciCheck: string | null }[];
  body: string;
}

const documentReviewSchema = conforms<DocumentReview>()(
  z.object({
    runId: idSchema,
    artifactId: idSchema,
    title: z.string(),
    version: z.number().int(),
    questions: z.array(
      z.object({
        key: z.string(),
        id: z.string().nullable(),
        text: z.string(),
        why: z.string().nullable(),
        options: z.array(z.object({ text: z.string(), suggested: z.boolean() })),
      }),
    ),
    moreQuestions: z.number().int(),
    since: z
      .object({
        version: z.number().int(),
        decision: tolerantEnum(['approve', 'reject'], 'reject'),
        comment: z.string().nullable(),
        changes: z.array(z.object({ kind: tolerantEnum(DOCUMENT_CHANGE_KINDS, 'changed'), id: z.string(), text: z.string(), before: z.string().nullable() })),
      })
      .nullable(),
    criteria: z.array(z.object({ key: z.string(), id: z.string(), text: z.string(), ciCheck: z.string().nullable() })),
    body: z.string(),
  }),
);

export const documentReviewResponseSchema = z.object({ review: documentReviewSchema.nullable() });
