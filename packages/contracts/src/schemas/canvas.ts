import { z } from 'zod';
import type { Id } from '../primitives.ts';
import type { CanvasDocument, CanvasRevision, CanvasRevisionSummary } from '../canvas.ts';
import type { KnowledgeScope } from '../knowledge.ts';
import { actorSchema } from '../api-responses.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from '../wire-schema.ts';

const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const revisionNumber = z.number().int().nonnegative();

const canvasDocumentSchema = conforms<CanvasDocument>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    channelId: idSchema,
    title: z.string().max(1000),
    body: z.string(),
    revision: revisionNumber,
    updatedBy: actorSchema.nullable(),
    updatedAt: isoDateSchema,
    createdAt: isoDateSchema,
    publishedDocId: nullableId,
    publishedAt: nullableDate,
  }),
);

const revisionShape = {
  canvasId: idSchema,
  revision: revisionNumber,
  title: z.string().max(1000),
  author: actorSchema.nullable(),
  createdAt: isoDateSchema,
  restoredFrom: revisionNumber.nullable(),
};

export interface CanvasResponse {
  canvas: CanvasDocument;
  canWrite: boolean;
}
export const canvasResponseSchema = conforms<CanvasResponse>()(z.looseObject({ canvas: canvasDocumentSchema, canWrite: z.boolean() }));

export interface CanvasDocumentResponse {
  canvas: CanvasDocument;
}
export const canvasDocumentResponseSchema = conforms<CanvasDocumentResponse>()(z.looseObject({ canvas: canvasDocumentSchema }));

export interface CanvasRevisionsResponse {
  revisions: CanvasRevisionSummary[];
}
export const canvasRevisionsResponseSchema = conforms<CanvasRevisionsResponse>()(z.looseObject({ revisions: z.array(z.looseObject({ ...revisionShape, size: z.number().int().nonnegative() })) }));

export interface CanvasRevisionResponse {
  revision: CanvasRevision;
}
export const canvasRevisionResponseSchema = conforms<CanvasRevisionResponse>()(z.looseObject({ revision: z.looseObject({ ...revisionShape, body: z.string() }) }));

export interface CanvasPublishResponse {
  canvas: CanvasDocument;
  doc: { id: Id; title: string; version: number; scope: KnowledgeScope['kind']; url: string; created: boolean };
}
export const canvasPublishResponseSchema = conforms<CanvasPublishResponse>()(
  z.looseObject({
    canvas: canvasDocumentSchema,
    doc: z.looseObject({
      id: idSchema,
      title: z.string().max(1000),
      version: z.number().int(),
      scope: tolerantEnum(['org', 'project', 'user', 'agent'], 'org'),
      url: z.string().max(4000),
      created: z.boolean(),
    }),
  }),
);
