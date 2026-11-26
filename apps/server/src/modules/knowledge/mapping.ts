import type { Actor, Id, KnowledgeDoc, KnowledgeScope } from '@hive/contracts';
import type { DocRow } from './types.ts';

export type Row = DocRow & { links: Id[] };

export function toScope(r: Pick<DocRow, 'scopeKind' | 'orgId' | 'projectId' | 'userId' | 'agentId'>): KnowledgeScope {
  switch (r.scopeKind) {
    case 'org':
      return { kind: 'org', orgId: r.orgId };
    case 'project':
      return { kind: 'project', orgId: r.orgId, projectId: r.projectId! };
    case 'user':
      return { kind: 'user', orgId: r.orgId, userId: r.userId! };
    case 'agent':
      return { kind: 'agent', orgId: r.orgId, agentId: r.agentId! };
  }
}

export function toActor(kind: Actor['kind'], id: Id | null): Actor {
  return kind === 'system' ? { kind: 'system' } : { kind, id: id! };
}

export function toDoc(r: Row): KnowledgeDoc {
  return {
    id: r.id,
    scope: toScope(r),
    type: r.type,
    title: r.title,
    body: r.body,
    tags: r.tags,
    links: r.links,
    author: toActor(r.authorKind, r.authorId),
    version: r.version,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

