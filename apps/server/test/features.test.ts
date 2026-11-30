import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FeaturesResponse, OrgWithRole } from '@hive/contracts';
import { loadPreviewFeatures } from '../src/core/features.ts';
import { createTestApp, type TestApp } from './helpers.ts';

describe('preview-features.json', () => {
  it('is valid and contains the v3 previews', () => {
    const ids = loadPreviewFeatures().map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(['inbox', 'channel-canvas', 'herdr']));
    // D46: the herdr integration is experimental and off until a person turns it on
    expect(loadPreviewFeatures().find((f) => f.id === 'herdr')?.default).toBe(false);
  });
});

describe('preview features API', () => {
  let t: TestApp;
  let owner: { token: string; orgId: string };
  let member: { token: string; userId: string };
  const headers = (token: string) => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    t = await createTestApp({
      previewFeatures: [
        { id: 'inbox', name: 'Inbox', description: 'x', platforms: ['web', 'desktop', 'mobile'], default: false },
        { id: 'canvas-x', name: 'Canvas', description: 'y', platforms: ['web'], default: true },
      ],
    });
    const a = await t.login('ala@example.com');
    const orgs = (await t.app.inject({ url: '/api/orgs', headers: headers(a.token) })).json() as { orgs: OrgWithRole[] };
    owner = { token: a.token, orgId: orgs.orgs[0]!.id };
    const j = await t.login('jan@example.com');
    member = { token: j.token, userId: j.user.id };
  });
  afterAll(() => t.close());

  const get = async (token: string, qs = '') => (await t.app.inject({ url: `/api/features${qs}`, headers: headers(token) })).json() as FeaturesResponse;
  const state = (r: FeaturesResponse, id: string) => r.features.find((f) => f.id === id)!;

  it('returns defaults and filters by platform', async () => {
    const r = await get(member.token);
    expect(state(r, 'inbox')).toMatchObject({ enabled: false, userEnabled: null, orgEnabled: true });
    expect(state(r, 'canvas-x').enabled).toBe(true);
    expect(state(await get(member.token, '?platform=mobile'), 'canvas-x').enabled).toBe(false);
    expect((await t.app.inject({ url: '/api/features' })).statusCode).toBe(401);
  });

  it('stores per-user toggles', async () => {
    const res = await t.app.inject({ method: 'PUT', url: '/api/me/features/inbox', headers: headers(member.token), payload: { enabled: true } });
    expect(res.statusCode).toBe(200);
    expect(state(res.json(), 'inbox')).toMatchObject({ enabled: true, userEnabled: true });
    expect(state(await get(owner.token), 'inbox').enabled).toBe(false);
    expect(await t.services.features.isEnabled('inbox', { orgId: owner.orgId, userId: member.userId })).toBe(true);
    expect(await t.services.features.isEnabled('unknown', { orgId: owner.orgId, userId: member.userId })).toBe(false);
    await t.app.inject({ method: 'PUT', url: '/api/me/features/inbox', headers: headers(member.token), payload: { enabled: null } });
    expect(state(await get(member.token), 'inbox').userEnabled).toBeNull();
    expect((await t.app.inject({ method: 'PUT', url: '/api/me/features/nope', headers: headers(member.token), payload: { enabled: true } })).statusCode).toBe(404);
  });

  it('lets admins switch a feature off for the org', async () => {
    await t.app.inject({ method: 'PUT', url: '/api/me/features/inbox', headers: headers(member.token), payload: { enabled: true } });
    const denied = await t.app.inject({ method: 'PUT', url: `/api/orgs/${owner.orgId}/features/inbox`, headers: { ...headers(member.token), 'x-hive-org': owner.orgId }, payload: { enabled: false } });
    expect(denied.statusCode).toBe(403);
    const ok = await t.app.inject({ method: 'PUT', url: `/api/orgs/${owner.orgId}/features/inbox`, headers: headers(owner.token), payload: { enabled: false } });
    expect(ok.statusCode).toBe(200);
    expect(state(await get(member.token), 'inbox')).toMatchObject({ enabled: false, orgEnabled: false, userEnabled: true });
    expect(await t.services.features.isOrgEnabled('inbox', owner.orgId)).toBe(false);
    await t.app.inject({ method: 'PUT', url: `/api/orgs/${owner.orgId}/features/inbox`, headers: headers(owner.token), payload: { enabled: null } });
    expect(state(await get(member.token), 'inbox').enabled).toBe(true);
    expect(await t.services.features.isOrgEnabled('unknown', owner.orgId)).toBe(false);
  });

  // Settings → Experimental in the desktop app: the webview (tauri://localhost) calls the server
  // cross-origin with a Bearer token, so every PUT needs a passing preflight and CORS headers on the answer.
  it('accepts the toggles cross-origin from the desktop app (preflight + request, both scopes)', async () => {
    const origin = 'tauri://localhost';
    const preflight = (url: string) =>
      t.app.inject({ method: 'OPTIONS', url, headers: { origin, 'access-control-request-method': 'PUT', 'access-control-request-headers': 'authorization,content-type,x-hive-org' } });
    const put = (token: string, url: string, enabled: boolean | null) => t.app.inject({ method: 'PUT', url, headers: { ...headers(token), origin, 'x-hive-org': owner.orgId }, payload: { enabled } });
    const own = '/api/me/features/inbox';
    const orgWide = `/api/orgs/${owner.orgId}/features/inbox`;

    for (const url of [own, orgWide]) {
      const pre = await preflight(url);
      expect(pre.statusCode).toBe(204);
      expect(pre.headers['access-control-allow-origin']).toBe(origin);
      expect(String(pre.headers['access-control-allow-methods']).split(/,\s*/)).toContain('PUT');
      expect(String(pre.headers['access-control-allow-headers'])).toContain('authorization');
    }

    // a member turns Inbox on for themselves; it takes effect right away
    const on = await put(member.token, own, true);
    expect(on.statusCode).toBe(200);
    expect(on.headers['access-control-allow-origin']).toBe(origin);
    expect(state(await get(member.token, '?platform=desktop'), 'inbox')).toMatchObject({ enabled: true, userEnabled: true });

    // a member may not change the org flag: a readable 403 (with CORS headers), not a network error
    const denied = await put(member.token, orgWide, false);
    expect(denied.statusCode).toBe(403);
    expect(denied.headers['access-control-allow-origin']).toBe(origin);

    // the owner switches it off for the org and back
    const off = await put(owner.token, orgWide, false);
    expect(off.statusCode).toBe(200);
    expect(off.headers['access-control-allow-origin']).toBe(origin);
    expect(state(await get(member.token, '?platform=desktop'), 'inbox')).toMatchObject({ enabled: false, orgEnabled: false, userEnabled: true });
    expect((await put(owner.token, orgWide, null)).statusCode).toBe(200);
    expect(state(await get(member.token, '?platform=desktop'), 'inbox').enabled).toBe(true);
    await put(member.token, own, null);
  });
});
