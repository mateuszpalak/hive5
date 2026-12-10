import { describe, expect, it } from 'vitest';
import { authTokenResponseSchema, featuresResponseSchema, orgMemberResponseSchema, sidebarLayoutResponseSchema } from './core.ts';
import { projectReposResponseSchema } from './org.ts';

const user = { id: 'u1', email: 'ala@example.com', name: 'Ala', avatarUrl: null, createdAt: '2026-01-01T00:00:00Z' };

describe('core response schemas', () => {
  it('a session token needs the user', () => {
    expect(authTokenResponseSchema.parse({ token: 't', expiresAt: '2027-01-01T00:00:00Z', user }).user.id).toBe('u1');
    expect(authTokenResponseSchema.safeParse({ token: 't', expiresAt: '2027-01-01T00:00:00Z', user: { id: 'u1' } }).success).toBe(false);
  });

  it('an unknown member role or repo role falls back to the safest value', () => {
    const member = orgMemberResponseSchema.parse({ member: { orgId: 'o1', userId: 'u1', role: 'emperor', joinedAt: '2026-01-01T00:00:00Z', user, online: true } });
    expect(member.member.role).toBe('member');
    const repo = {
      id: 'r1',
      orgId: 'o1',
      projectId: 'p1',
      slug: 'web',
      name: 'web',
      role: 'mainframe',
      description: '',
      sourceKind: 'github',
      source: 'acme/web',
      githubRepo: 'acme/web',
      defaultBranch: null,
      primary: true,
      position: 0,
      createdAt: '2026-01-01T00:00:00Z',
      updatedAt: '2026-01-01T00:00:00Z',
    };
    expect(projectReposResponseSchema.parse({ repos: [repo] }).repos[0]!.role).toBe('other');
  });

  it('preview features drop an unknown platform; sidebar layouts check the scope', () => {
    const feature = { id: 'inbox', name: 'Inbox', description: '', platforms: ['web', 'watch'], default: false, orgEnabled: true, userEnabled: null, enabled: false };
    expect(featuresResponseSchema.parse({ features: [feature] }).features[0]!.platforms).toEqual(['web']);
    const layout = { scope: 'channels', groups: [{ id: 'g1', name: 'Team', items: [] }], collapsed: [], source: 'personal', orgDefault: null };
    expect(sidebarLayoutResponseSchema.parse({ layout }).layout.groups).toHaveLength(1);
    expect(sidebarLayoutResponseSchema.safeParse({ layout: { ...layout, scope: 'tasks' } }).success).toBe(false);
  });
});
