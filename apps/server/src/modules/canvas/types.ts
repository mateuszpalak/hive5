import type { Actor, CanvasAgentToolsInput, CanvasDocument, Id, KnowledgeScope } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';

/** Result of "Publish to knowledge". */
export interface CanvasPublishResult {
  canvas: CanvasDocument;
  doc: { id: Id; title: string; version: number; scope: KnowledgeScope['kind']; url: string; created: boolean };
}

export type { CanvasAgentToolsInput } from '@hive/contracts';

declare module '@hive/contracts' {
  interface CanvasService {
    /**
     * agent tools `canvas_get` / `canvas_set` / `canvas_append` for a run (server only — tool
     * definitions come from @hive/plugin-sdk). Access = the acting user's channel access.
     */
    agentTools(input: CanvasAgentToolsInput): ToolDefinition[];
  }
}

/** Row of `canvas_documents` (camelCase). */
export interface CanvasRow {
  id: Id;
  orgId: Id;
  channelId: Id;
  title: string;
  body: string;
  revision: number;
  updatedByKind: Actor['kind'] | null;
  updatedById: Id | null;
  publishedDocId: Id | null;
  publishedAt: string | null;
  publishedRevision: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionRow {
  canvasId: Id;
  revision: number;
  title: string;
  body: string;
  authorKind: Actor['kind'] | null;
  authorId: Id | null;
  restoredFrom: number | null;
  createdAt: string;
}
