import { z } from 'zod';
import type { Actor, Id, IsoDate } from './domain.ts';
import type { ApiErrorCode } from './api-errors.ts';

/**
 * PLAN §15.1 p.11 — channel document (canvas): one markdown document per channel with a version
 * history and restore. Every write carries `expectedRevision`; a stale one is a conflict (HTTP 409
 * with the current document), so concurrent edits by people and agents never overwrite silently.
 * Agents use the MCP tools `canvas_get` / `canvas_set`.
 */

export const CANVAS_MAX_BYTES = 256 * 1024;

export interface CanvasDocument {
  id: Id;
  orgId: Id;
  channelId: Id;
  title: string;
  body: string;
  /** 0 = never written (empty document); every successful write increments it */
  revision: number;
  updatedBy: Actor | null;
  updatedAt: IsoDate;
  createdAt: IsoDate;
  /** knowledge doc the canvas was last published to (null = never) */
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
  /** set when this revision restored an older one */
  restoredFrom: number | null;
}

/** revision list entry (without body) */
export type CanvasRevisionSummary = Omit<CanvasRevision, 'body'> & { size: number };

export const canvasSetBodySchema = z.object({
  body: z.string().max(CANVAS_MAX_BYTES),
  title: z.string().trim().max(200).optional(),
  /** the revision the writer based the edit on (0 for the first write) */
  expectedRevision: z.number().int().min(0),
});
export type CanvasSetBody = z.infer<typeof canvasSetBodySchema>;

export const canvasRestoreBodySchema = z.object({
  revision: z.number().int().min(1),
  expectedRevision: z.number().int().min(0),
});
export type CanvasRestoreBody = z.infer<typeof canvasRestoreBodySchema>;

export const canvasPublishBodySchema = z.object({
  /** knowledge scope; default: the channel's project, else org */
  scope: z.enum(['org', 'project']).optional(),
  title: z.string().trim().min(1).max(200).optional(),
});
export type CanvasPublishBody = z.infer<typeof canvasPublishBodySchema>;

/** error code of the 409 body when `expectedRevision` is stale */
export const CANVAS_CONFLICT_CODE = 'canvas_conflict' satisfies ApiErrorCode;

export interface CanvasConflictDetails {
  expectedRevision: number;
  current: CanvasDocument;
}

export type CanvasWriteResult = { ok: true; canvas: CanvasDocument } | { ok: false; conflict: CanvasConflictDetails };

/** MCP tool names exposed to agents */
export const CANVAS_MCP_TOOLS = { get: 'canvas_get', set: 'canvas_set', append: 'canvas_append' } as const;

/**
 * Render `{{variable}}` placeholders (channel templates). Unknown variables are left as they are
 * so the author sees what is missing; keys are `[A-Za-z_][A-Za-z0-9_.]*`.
 */
export function renderTemplateVariables(template: string, vars: Readonly<Record<string, string | number | null | undefined>>): string {
  return template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g, (whole, key: string) => {
    const v = vars[key];
    return v === undefined || v === null ? whole : String(v);
  });
}

/** Variable names used in a template (unique, in order of appearance). */
export function templateVariables(template: string): string[] {
  const out: string[] = [];
  for (const m of template.matchAll(/\{\{\s*([A-Za-z_][A-Za-z0-9_.]*)\s*\}\}/g)) if (!out.includes(m[1]!)) out.push(m[1]!);
  return out;
}

/** Input of `CanvasService.agentTools` (server-side tool definitions for one agent run). */
export interface CanvasAgentToolsInput {
  orgId: Id;
  agentId: Id;
  /** user whose channel access applies (the run's acting user) */
  actingUserId: Id;
  /** default channel of the run (chat turn) — tools accept an explicit channelId too */
  channelId?: Id | null;
  /**
   * PLAN §15.1 p.3b: the run has no owner authority (webhook, event, someone else) — other
   * channels than `channelId` are allowed only when public
   */
  onlyRunChannelOrPublic?: boolean;
}
