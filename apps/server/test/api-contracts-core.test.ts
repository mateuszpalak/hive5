import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  apiTokenCreatedResponseSchema,
  apiTokensResponseSchema,
  authTokenResponseSchema,
  featuresResponseSchema,
  orgInviteResponseSchema,
  orgInvitesResponseSchema,
  orgMemberResponseSchema,
  orgMembersResponseSchema,
  projectReposResponseSchema,
  projectResponseSchema,
  projectsResponseSchema,
  sidebarLayoutResponseSchema,
  userResponseSchema,
  userSettingsResponseSchema,
  type AuthTokenResponse,
} from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

let t: TestApp;
let ala: AuthTokenResponse;
let orgId: string;

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(ala.token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
  return schema.parse(body);
}

beforeAll(async () => {
  t = await createTestApp();
  const res = await t.app.inject({ method: 'POST', url: '/auth/dev-login', payload: { email: 'ala@core-contracts.test', name: 'Ala', client: 'desktop' } });
  ala = expectContract(authTokenResponseSchema, res.json());
  const me = await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(ala.token) });
  orgId = (me.json() as { orgs: { id: string }[] }).orgs[0]!.id;
});

afterAll(async () => {
  await t?.close();
});

describe('core responses the web shell reads match the contracts (PLQ-643 plan row 3.6, app and lib)', () => {
  it('projects and their repositories', async () => {
    const { project } = expectContract(projectResponseSchema, await call('POST', '/api/projects', { name: 'Shop', description: 'Online shop' }));
    expectContract(projectResponseSchema, await call('PATCH', `/api/projects/${project.id}`, { description: 'The shop' }));
    expectContract(projectsResponseSchema, await call('GET', '/api/projects'));
    expectContract(projectsResponseSchema, await call('GET', '/api/projects?archived=1'));
    const created = expectContract(projectReposResponseSchema, await call('POST', `/api/projects/${project.id}/repos`, { name: 'web', sourceKind: 'github', source: 'acme/web' }));
    const repo = created.repos[0]!;
    expectContract(projectReposResponseSchema, await call('GET', `/api/projects/${project.id}/repos`));
    expectContract(projectReposResponseSchema, await call('PATCH', `/api/projects/${project.id}/repos/${repo.id}`, { description: 'Storefront' }));
    expectContract(projectReposResponseSchema, await call('DELETE', `/api/projects/${project.id}/repos/${repo.id}`));
  });

  it('members, invites and the own profile', async () => {
    expectContract(orgMembersResponseSchema, await call('GET', `/api/orgs/${orgId}/members`));
    expectContract(orgMemberResponseSchema, await call('GET', `/api/orgs/${orgId}/members/${ala.user.id}`));
    const { invite } = expectContract(orgInviteResponseSchema, await call('POST', `/api/orgs/${orgId}/invites`, { email: 'bob@core-contracts.test', role: 'member' }));
    expectContract(orgInvitesResponseSchema, await call('GET', `/api/orgs/${orgId}/invites`));
    expectContract(orgInviteResponseSchema, await call('POST', `/api/orgs/${orgId}/invites/${invite.id}/resend`, {}));
    expectContract(userResponseSchema, await call('PATCH', '/api/me/profile', { name: 'Ala K.' }));
    expectContract(userSettingsResponseSchema, await call('PATCH', '/api/me/settings', { theme: 'dark' }));
  });

  it('API tokens, preview features and sidebar layouts', async () => {
    expectContract(apiTokenCreatedResponseSchema, await call('POST', '/api/me/tokens', { name: 'Laptop' }));
    expect(expectContract(apiTokensResponseSchema, await call('GET', '/api/me/tokens')).tokens.length).toBeGreaterThan(0);
    const { features } = expectContract(featuresResponseSchema, await call('GET', '/api/features?platform=web'));
    const feature = features[0]!;
    expect(feature).toBeTruthy();
    expectContract(featuresResponseSchema, await call('PUT', `/api/me/features/${feature.id}`, { enabled: true }));
    expectContract(featuresResponseSchema, await call('PUT', `/api/orgs/${orgId}/features/${feature.id}`, { enabled: null }));
    expectContract(sidebarLayoutResponseSchema, await call('GET', '/api/sidebar-layouts/channels'));
    const groups = [{ id: 'g1', name: 'Team', items: [] }];
    expectContract(sidebarLayoutResponseSchema, await call('PATCH', '/api/sidebar-layouts/channels', { groups, collapsed: ['g1'] }));
    expectContract(sidebarLayoutResponseSchema, await call('PUT', '/api/sidebar-layouts/channels/org-default', { groups }));
  });
});
