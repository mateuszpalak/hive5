import type { Actor, Id, IsoDate, KnowledgeDoc, KnowledgeDocType, KnowledgeScope, KnowledgeService, MemoryItem, Task } from '@hive/contracts';

/**
 * Contract extensions owned by the knowledge module (declaration merging — the base methods of
 * KnowledgeService stay exactly as declared in packages/contracts).
 */
/** The knowledge service (readDoc/deleteDoc/forget are part of the shared contract). */
export type KnowledgeServiceImpl = KnowledgeService;

export type ScopeKind = KnowledgeScope['kind'];

export const SCOPE_KINDS = ['org', 'project', 'user', 'agent'] as const satisfies readonly ScopeKind[];

/** Types offered in the UI (memory docs are handled by remember/recall). */
export const DOC_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const satisfies readonly KnowledgeDocType[];
export const ALL_DOC_TYPES = [...DOC_TYPES, 'memory'] as const satisfies readonly KnowledgeDocType[];

export type DocSource = 'hive' | 'marketplace';

/** Raw row of knowledge_docs (camelCase). */
export interface DocRow {
  id: Id;
  orgId: Id;
  scopeKind: ScopeKind;
  projectId: Id | null;
  userId: Id | null;
  agentId: Id | null;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  authorKind: Actor['kind'];
  authorId: Id | null;
  version: number;
  source: DocSource;
  sourceSlug: string | null;
  sourceVersion: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface DocMeta {
  source: DocSource;
  sourceSlug: string | null;
  sourceVersion: string | null;
}

/** Document without the body — used by list/tree responses. */
export interface DocSummary extends Omit<KnowledgeDoc, 'body'> {
  excerpt: string;
  source: DocSource;
  authorName: string;
}

export interface DocVersion {
  docId: Id;
  version: number;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  author: Actor;
  authorName: string;
  message: string;
  createdAt: IsoDate;
}

/**
 * Listing method of the tasks service used by the MCP `list_tasks` tool. It is not part of the base
 * TasksService contract (the tasks module adds it), so it is detected at call time.
 */
export interface TasksLister {
  listTasks?: (filter: { projectId?: Id; orgId?: Id; status?: string[]; limit?: number }) => Promise<Task[]>;
}
