import type { Actor } from '../identity.ts';
import type { Id } from '../primitives.ts';
import type { CanvasDocument, CanvasRevision, CanvasRevisionSummary, CanvasWriteResult } from '../canvas.ts';

export interface CanvasService {
  get(channelId: Id): Promise<CanvasDocument>;
  set(channelId: Id, input: { body: string; title?: string; expectedRevision: number }, actor: Actor): Promise<CanvasWriteResult>;
  append?(channelId: Id, input: { text: string; section?: string | null }, actor: Actor): Promise<CanvasDocument>;
  restore?(channelId: Id, input: { revision: number; expectedRevision: number }, actor: Actor): Promise<CanvasWriteResult>;
  listRevisions?(channelId: Id, opts?: { before?: number; limit?: number }): Promise<CanvasRevisionSummary[]>;
  getRevision?(channelId: Id, revision: number): Promise<CanvasRevision | null>;
}
