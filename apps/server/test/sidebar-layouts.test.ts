import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, HiveEventMap, SidebarLayout } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';

describe('sidebar layouts (idea U8)', () => {
  let t: TestApp;
  let ala: AuthTokenResponse; // owner
  let bartek: AuthTokenResponse; // member

  beforeAll(async () => {
    t = await createTestApp();
    ala = await t.login('ala@example.com', 'Ala');
    bartek = await t.login('bartek@example.com', 'Bartek');
  });
  afterAll(() => t.close());

  const get = async (token: string, scope = 'channels') => {
    const res = await t.app.inject({ url: `/api/sidebar-layouts/${scope}`, headers: t.bearer(token) });
    expect(res.statusCode).toBe(200);
    return (res.json() as { layout: SidebarLayout }).layout;
  };
  const patch = (token: string, payload: object, scope = 'channels') =>
    t.app.inject({ method: 'PATCH', url: `/api/sidebar-layouts/${scope}`, headers: t.bearer(token), payload });
  const setDefault = (token: string, payload: object, scope = 'channels') =>
    t.app.inject({ method: 'PUT', url: `/api/sidebar-layouts/${scope}/org-default`, headers: t.bearer(token), payload });

  it('starts empty and saves own groups, deduplicating items', async () => {
    expect(await get(ala.token)).toEqual({ scope: 'channels', groups: [], collapsed: [], source: 'none', orgDefault: null });

    const events: HiveEventMap['sidebar.layout.changed'][] = [];
    const off = t.bus.on('sidebar.layout.changed', (p) => void events.push(p));
    const res = await patch(ala.token, {
      groups: [
        { id: 'proj', name: '  Projekty ', items: [A, B] },
        { id: 'team', name: 'Zespół', items: [B, C] },
        { id: 'proj', name: 'duplikat', items: [] },
      ],
    });
    expect(res.statusCode).toBe(200);
    const layout = (res.json() as { layout: SidebarLayout }).layout;
    expect(layout.source).toBe('personal');
    expect(layout.groups).toEqual([
      { id: 'proj', name: 'Projekty', items: [A, B] },
      { id: 'team', name: 'Zespół', items: [C] },
    ]);
    await t.bus.idle();
    off();
    expect(events).toEqual([expect.objectContaining({ scope: 'channels', userId: ala.user.id })]);

    // collapsing keeps the groups; scopes are separate
    await patch(ala.token, { collapsed: ['team'] });
    expect(await get(ala.token)).toMatchObject({ groups: layout.groups, collapsed: ['team'] });
    expect((await get(ala.token, 'agents')).groups).toEqual([]);
    // nobody else sees it
    expect((await get(bartek.token)).source).toBe('none');
  });

  it('validates the body and the scope', async () => {
    expect((await patch(ala.token, {})).statusCode).toBe(400);
    expect((await patch(ala.token, { groups: [{ id: 'x y', name: 'a', items: [] }] })).statusCode).toBe(400);
    expect((await patch(ala.token, { groups: [{ id: 'x', name: '   ', items: [] }] })).statusCode).toBe(400);
    expect((await patch(ala.token, { groups: [{ id: 'x', name: 'a', items: ['nope'] }] })).statusCode).toBe(400);
    expect((await patch(ala.token, { groups: [], extra: 1 })).statusCode).toBe(400);
    expect((await t.app.inject({ url: '/api/sidebar-layouts/tasks', headers: t.bearer(ala.token) })).statusCode).toBe(400);
  });

  it('lets admins publish an org default that members follow until they arrange their own', async () => {
    expect((await setDefault(bartek.token, { groups: [] })).statusCode).toBe(403);

    const events: HiveEventMap['sidebar.layout.changed'][] = [];
    const off = t.bus.on('sidebar.layout.changed', (p) => void events.push(p));
    expect((await setDefault(ala.token, { groups: [{ id: 'inc', name: 'Incydenty', items: [A] }] })).statusCode).toBe(200);
    await t.bus.idle();
    off();
    expect(events).toEqual([expect.objectContaining({ userId: null })]);

    const seen = await get(bartek.token);
    expect(seen).toMatchObject({ source: 'org', groups: [{ id: 'inc', name: 'Incydenty', items: [A] }] });
    // collapsing an org group does not detach from the default
    await patch(bartek.token, { collapsed: ['inc'] });
    expect(await get(bartek.token)).toMatchObject({ source: 'org', collapsed: ['inc'] });
    // own groups win; null goes back to the default (collapsed state kept)
    await patch(bartek.token, { groups: [{ id: 'inc', name: 'Moje', items: [B] }] });
    expect((await get(bartek.token)).source).toBe('personal');
    await patch(bartek.token, { groups: null });
    expect(await get(bartek.token)).toMatchObject({ source: 'org', groups: [{ name: 'Incydenty' }], collapsed: ['inc'] });
    // the admin's own layout still wins for the admin
    expect((await get(ala.token)).source).toBe('personal');

    expect((await setDefault(ala.token, { groups: null })).statusCode).toBe(200);
    expect(await get(bartek.token)).toMatchObject({ source: 'none', groups: [], orgDefault: null });
  });
});
