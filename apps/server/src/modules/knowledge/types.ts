import type { Actor, Id, IsoDate, KnowledgeDoc, KnowledgeDocType, KnowledgeScope, KnowledgeService } from '@hive/contracts';

export type KnowledgeServiceImpl = KnowledgeService;

export type ScopeKind = KnowledgeScope['kind'];

export const SCOPE_KINDS = ['org', 'project', 'user', 'agent'] as const satisfies readonly ScopeKind[];

export const DOC_TYPES = ['note', 'prd', 'adr', 'acceptance_criteria', 'guideline', 'artifact'] as const satisfies readonly KnowledgeDocType[];
export const ALL_DOC_TYPES = [...DOC_TYPES, 'memory'] as const satisfies readonly KnowledgeDocType[];

export type DocSource = 'hive' | 'marketplace';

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
