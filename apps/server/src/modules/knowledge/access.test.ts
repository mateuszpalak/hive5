import { describe, expect, it } from 'vitest';
import { canAccessMemories, canDelete, canEdit, canRead, canWriteScope, visibility, type DocTarget, type Viewer } from './access.ts';

const ORG = 'org-1';
const alice: Viewer = { actor: { kind: 'user', id: 'alice' }, orgId: ORG, role: 'member' };
const admin: Viewer = { actor: { kind: 'user', id: 'boss' }, orgId: ORG, role: 'admin' };
const outsider: Viewer = { actor: { kind: 'user', id: 'eve' }, orgId: ORG, role: null };
const agent: Viewer = { actor: { kind: 'agent', id: 'bot' }, orgId: ORG, role: null };
const agentForAlice: Viewer = { ...agent, actingUserId: 'alice' };
const system: Viewer = { actor: { kind: 'system' }, orgId: ORG, role: null };

function doc(partial: Partial<DocTarget>): DocTarget {
  return { orgId: ORG, scopeKind: 'org', userId: null, agentId: null, type: 'note', source: 'hive', authorKind: 'user', authorId: 'someone', ...partial };
}

describe('canRead', () => {
  it('org and project docs are visible to members and agents', () => {
    for (const d of [doc({}), doc({ scopeKind: 'project' })]) {
      expect(canRead(d, alice)).toBe(true);
      expect(canRead(d, agent)).toBe(true);
      expect(canRead(d, outsider)).toBe(false);
    }
  });

  it('never crosses orgs', () => {
    expect(canRead(doc({ orgId: 'other' }), alice)).toBe(false);
    expect(canRead(doc({ orgId: 'other' }), system)).toBe(false);
  });

  it('private docs: owner and agents acting for the owner only', () => {
    const priv = doc({ scopeKind: 'user', userId: 'alice' });
    expect(canRead(priv, alice)).toBe(true);
    expect(canRead(priv, admin)).toBe(false);
    expect(canRead(priv, agent)).toBe(false);
    expect(canRead(priv, agentForAlice)).toBe(true);
    expect(canRead(priv, system)).toBe(true);
  });

  it('agent memory: the agent itself and humans of the org', () => {
    const mem = doc({ scopeKind: 'agent', agentId: 'bot' });
    expect(canRead(mem, agent)).toBe(true);
    expect(canRead(mem, { ...agent, actor: { kind: 'agent', id: 'other-bot' } })).toBe(false);
    expect(canRead(mem, alice)).toBe(true);
  });
});

describe('canWriteScope / canEdit', () => {
  it('members and agents write org/project notes', () => {
    expect(canWriteScope(doc({}), 'note', alice)).toBe(true);
    expect(canWriteScope(doc({ scopeKind: 'project' }), 'adr', agent)).toBe(true);
    expect(canWriteScope(doc({}), 'note', outsider)).toBe(false);
  });

  it('guidelines need an admin and are never written by agents', () => {
    expect(canWriteScope(doc({}), 'guideline', alice)).toBe(false);
    expect(canWriteScope(doc({ scopeKind: 'project' }), 'guideline', admin)).toBe(true);
    expect(canWriteScope(doc({ scopeKind: 'project' }), 'guideline', agent)).toBe(false);
    // a private guideline-type note is fine
    expect(canWriteScope(doc({ scopeKind: 'user', userId: 'alice' }), 'guideline', alice)).toBe(true);
  });

  it('private scope only for the owner', () => {
    expect(canWriteScope(doc({ scopeKind: 'user', userId: 'alice' }), 'note', alice)).toBe(true);
    expect(canWriteScope(doc({ scopeKind: 'user', userId: 'alice' }), 'note', admin)).toBe(false);
    expect(canWriteScope(doc({ scopeKind: 'user', userId: 'alice' }), 'note', agentForAlice)).toBe(true);
  });

  it('agent scope: the agent or an admin', () => {
    const t = doc({ scopeKind: 'agent', agentId: 'bot' });
    expect(canWriteScope(t, 'note', agent)).toBe(true);
    expect(canWriteScope(t, 'note', admin)).toBe(true);
    expect(canWriteScope(t, 'note', alice)).toBe(false);
  });

  it('marketplace docs are read-only', () => {
    const d = doc({ type: 'guideline', source: 'marketplace', authorKind: 'system', authorId: null });
    expect(canRead(d, admin)).toBe(true);
    expect(canEdit(d, admin)).toBe(false);
    expect(canDelete(d, admin)).toBe(false);
    expect(canEdit(d, system)).toBe(false);
  });
});

describe('canDelete', () => {
  it('author, admin or scope owner', () => {
    const mine = doc({ authorId: 'alice' });
    expect(canDelete(mine, alice)).toBe(true);
    expect(canDelete(doc({}), alice)).toBe(false);
    expect(canDelete(doc({}), admin)).toBe(true);
    expect(canDelete(doc({ scopeKind: 'user', userId: 'alice', authorKind: 'agent', authorId: 'bot' }), alice)).toBe(true);
    expect(canDelete(doc({ scopeKind: 'agent', agentId: 'bot' }), agent)).toBe(true);
  });

  it('members cannot delete guidelines even if they authored them', () => {
    expect(canDelete(doc({ type: 'guideline', authorId: 'alice' }), alice)).toBe(false);
  });
});

describe('visibility', () => {
  it('mirrors canRead for SQL', () => {
    expect(visibility(outsider)).toBeNull();
    expect(visibility(system)).toEqual({ all: true, userIds: [], agentIds: 'all' });
    expect(visibility(alice)).toEqual({ all: false, userIds: ['alice'], agentIds: 'all' });
    expect(visibility(agentForAlice)).toEqual({ all: false, userIds: ['alice'], agentIds: ['bot'] });
    expect(visibility(agent)).toEqual({ all: false, userIds: [], agentIds: ['bot'] });
  });
});

describe('canAccessMemories', () => {
  it('own memories, agents read acting user memories, admins manage agent memories', () => {
    expect(canAccessMemories({ kind: 'user', id: 'alice' }, alice, 'write')).toBe(true);
    expect(canAccessMemories({ kind: 'user', id: 'alice' }, admin, 'read')).toBe(false);
    expect(canAccessMemories({ kind: 'user', id: 'alice' }, agentForAlice, 'read')).toBe(true);
    expect(canAccessMemories({ kind: 'user', id: 'alice' }, agentForAlice, 'write')).toBe(false);
    expect(canAccessMemories({ kind: 'agent', id: 'bot' }, alice, 'read')).toBe(true);
    expect(canAccessMemories({ kind: 'agent', id: 'bot' }, alice, 'write')).toBe(false);
    expect(canAccessMemories({ kind: 'agent', id: 'bot' }, admin, 'write')).toBe(true);
    expect(canAccessMemories({ kind: 'agent', id: 'bot' }, agent, 'write')).toBe(true);
    expect(canAccessMemories({ kind: 'user', id: 'alice' }, outsider, 'read')).toBe(false);
  });
});
