import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

describe('dashboard settings on /api/me/settings', () => {
  let t: TestApp;
  let user: AuthTokenResponse;
  beforeAll(async () => {
    t = await createTestApp();
    user = await t.login('dash@example.com', 'Dana Dash');
  });
  afterAll(() => t.close());

  it('stores valid dashboard settings, drops unknown widgets and refuses malformed ones', async () => {
    const h = t.bearer(user.token);
    const dashboard = {
      widgets: [
        { id: 'limits', visible: false },
        { id: 'retired', visible: true },
      ],
      askAgentId: { o1: 'a1' },
    };
    const ok = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { dashboard } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().settings.dashboard).toEqual({ widgets: [{ id: 'limits', visible: false }], askAgentId: { o1: 'a1' } });
    for (const bad of ['all', { widgets: 'all' }, { widgets: [{ id: 'limits' }] }, { askAgentId: { o1: 7 } }, { recapSeenAt: [] }]) {
      const res = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { dashboard: bad } });
      expect(res.statusCode).toBe(400);
    }
    const me = await t.app.inject({ url: '/api/me', headers: h });
    expect(me.json().settings.dashboard).toEqual({ widgets: [{ id: 'limits', visible: false }], askAgentId: { o1: 'a1' } });
  });
});
