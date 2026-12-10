import type { Actor, CanvasAgentToolsInput, CanvasDocument, Id, KnowledgeScope } from '@hive/contracts';
import type { ToolDefinition } from '@hive/plugin-sdk';

export interface CanvasPublishResult {
  canvas: CanvasDocument;
  doc: { id: Id; title: string; version: number; scope: KnowledgeScope['kind']; url: string; created: boolean };
}

export type { CanvasAgentToolsInput } from '@hive/contracts';

declare module '@hive/contracts' {
  interface CanvasService {
    agentTools(input: CanvasAgentToolsInput): ToolDefinition[];
  }
}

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
