import { roleAtLeast, type Actor, type Id, type KnowledgeDocType, type OrgRole } from '@hive/contracts';
import type { DocSource, ScopeKind } from './types.ts';

/**
 * Scope-based access control for knowledge documents (pure functions, unit tested).
 *
 * Read:
 *   - org / project docs: every org member and every agent of the org
 *   - user (private) docs: only the owner, or an agent acting on the owner's behalf
 *   - agent docs (agent memory): the agent itself and org members (transparency)
 * Write:
 *   - org / project docs: members and agents; guidelines (rules) need an admin and are never
 *     writable by agents (they are injected into every agent's instructions)
 *   - user docs: the owner (or an agent acting for them)
 *   - agent docs: the agent itself or an org admin
 *   - marketplace-sourced docs are read-only (managed by installing/uninstalling)
 * Delete: author, scope owner or org admin (never marketplace-sourced docs).
 */

export interface Viewer {
  actor: Actor;
  orgId: Id;
  /** org role when actor is a user (null = not a member) */
  role: OrgRole | null;
  /** agents acting on behalf of a user */
  actingUserId?: Id | undefined;
}

export interface ScopeTarget {
  orgId: Id;
  scopeKind: ScopeKind;
  userId: Id | null;
  agentId: Id | null;
}

export interface DocTarget extends ScopeTarget {
  type: KnowledgeDocType;
  source: DocSource;
  authorKind: Actor['kind'];
  authorId: Id | null;
}

function isMember(v: Viewer): boolean {
  return v.actor.kind !== 'user' || v.role !== null;
}

export function canRead(doc: ScopeTarget, v: Viewer): boolean {
  if (doc.orgId !== v.orgId || !isMember(v)) return false;
  const { actor } = v;
  if (actor.kind === 'system') return true;
  switch (doc.scopeKind) {
    case 'org':
    case 'project':
      return true;
    case 'user':
      return actor.kind === 'user' ? doc.userId === actor.id : !!v.actingUserId && doc.userId === v.actingUserId;
    case 'agent':
      return actor.kind === 'user' ? true : doc.agentId === actor.id;
  }
}

/** May the viewer create a doc of `type` in the scope (or change an existing doc into it)? */
export function canWriteScope(target: ScopeTarget, type: KnowledgeDocType, v: Viewer): boolean {
  if (target.orgId !== v.orgId || !isMember(v)) return false;
  const { actor } = v;
  if (actor.kind === 'system') return true;
  const admin = actor.kind === 'user' && v.role !== null && roleAtLeast(v.role, 'admin');
  if (type === 'guideline' && (target.scopeKind === 'org' || target.scopeKind === 'project')) {
    return admin;
  }
  switch (target.scopeKind) {
    case 'org':
    case 'project':
      return true;
    case 'user':
      return actor.kind === 'user' ? target.userId === actor.id : !!v.actingUserId && target.userId === v.actingUserId;
    case 'agent':
      return actor.kind === 'agent' ? target.agentId === actor.id : admin;
  }
}

export function canEdit(doc: DocTarget, v: Viewer): boolean {
  if (doc.source === 'marketplace') return false;
  return canRead(doc, v) && canWriteScope(doc, doc.type, v);
}

export function canDelete(doc: DocTarget, v: Viewer): boolean {
  if (doc.source === 'marketplace') return false;
  if (!canRead(doc, v)) return false;
  const { actor } = v;
  if (actor.kind === 'system') return true;
  if (actor.kind === 'user' && v.role !== null && roleAtLeast(v.role, 'admin')) return true;
  if (doc.type === 'guideline' && (doc.scopeKind === 'org' || doc.scopeKind === 'project')) return false;
  if (doc.authorKind === actor.kind && doc.authorId === actor.id) return true;
  if (doc.scopeKind === 'user') return canWriteScope(doc, doc.type, v);
  if (doc.scopeKind === 'agent') return actor.kind === 'agent' && doc.agentId === actor.id;
  return false;
}

/**
 * Parameters for the SQL visibility predicate (see service.ts `visibleSql`), equivalent to
 * `canRead` for all docs of the viewer's org.
 */
export interface Visibility {
  /** see every scope (system) */
  all: boolean;
  /** private docs of these users are visible */
  userIds: Id[];
  /** agent docs: 'all' or these agent ids */
  agentIds: Id[] | 'all';
}

export function visibility(v: Viewer): Visibility | null {
  if (!isMember(v)) return null;
  const { actor } = v;
  if (actor.kind === 'system') return { all: true, userIds: [], agentIds: 'all' };
  if (actor.kind === 'user') return { all: false, userIds: [actor.id], agentIds: 'all' };
  return { all: false, userIds: v.actingUserId ? [v.actingUserId] : [], agentIds: [actor.id] };
}

/** May the viewer read/write memories of `owner`? (users: own; agents: own; admins can read agent memories) */
export function canAccessMemories(owner: { kind: 'user' | 'agent'; id: Id }, v: Viewer, mode: 'read' | 'write'): boolean {
  if (!isMember(v)) return false;
  const { actor } = v;
  if (actor.kind === 'system') return true;
  if (actor.kind === owner.kind && actor.id === owner.id) return true;
  if (actor.kind === 'agent' && owner.kind === 'user') return mode === 'read' && v.actingUserId === owner.id;
  if (actor.kind === 'user' && owner.kind === 'agent') {
    return mode === 'read' || (v.role !== null && roleAtLeast(v.role, 'admin'));
  }
  return false;
}
