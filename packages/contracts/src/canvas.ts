import { z } from 'zod';
import type { Actor } from './identity.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { ApiErrorCode } from './api-errors.ts';

export const CANVAS_MAX_BYTES = 256 * 1024;

export interface CanvasDocument {
  id: Id;
  orgId: Id;
  channelId: Id;
  title: string;
  body: string;
  revision: number;
  updatedBy: Actor | null;
  updatedAt: IsoDate;
  createdAt: IsoDate;
  publishedDocId: Id | null;
  publishedAt: IsoDate | null;
}

export interface CanvasRevision {
  canvasId: Id;
  revision: number;
  title: string;
  body: string;
  author: Actor | null;
  createdAt: IsoDate;
  restoredFrom: number | null;
}

export type CanvasRevisionSummary = Omit<CanvasRevision, 'body'> & { size: number };

export const canvasSetBodySchema = z.object({
  body: z.string().max(CANVAS_MAX_BYTES),
  title: z.string().trim().max(200).optional(),
  expectedRevision: z.number().int().min(0),
});
export type CanvasSetBody = z.infer<typeof canvasSetBodySchema>;

export const canvasRestoreBodySchema = z.object({
  revision: z.number().int().min(1),
  expectedRevision: z.number().int().min(0),
});
export type CanvasRestoreBody = z.infer<typeof canvasRestoreBodySchema>;

export const canvasPublishBodySchema = z.object({
  scope: z.enum(['org', 'project']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
export type CanvasPublishBody = z.infer<typeof canvasPublishBodySchema>;

export const CANVAS_CONFLICT_CODE = 'canvas_conflict' satisfies ApiErrorCode;

export interface CanvasConflictDetails {
  expectedRevision: number;
  current: CanvasDocument;
}

export type CanvasWriteResult = { ok: true; canvas: CanvasDocument } | { ok: false; conflict: CanvasConflictDetails };

export const CANVAS_MCP_TOOLS = { get: 'canvas_get', set: 'canvas_set', append: 'canvas_append' } as const;

export function renderTemplateVariables(template: string, vars: Readonly<Record<string, string | number | null | undefined>>): string {
  return template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g, (whole, key: string) => {
    const v = vars[key];
    return v === undefined || v === null ? whole : String(v);
  });
}

export function templateVariables(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

export interface CanvasAgentToolsInput {
  orgId: Id;
  agentId: Id;
  actingUserId: Id;
  channelId?: Id | null;
  onlyRunChannelOrPublic?: boolean;
}
