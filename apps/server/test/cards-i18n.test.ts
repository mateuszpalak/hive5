import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LOCALE_HEADER, type DashboardData, type InboxResponse, type Task, type TaskBoard } from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';

/**
 * PLQ-490 (D42): Dashboard and Inbox cards are written per request in the viewer's language (the
 * language the client shows, else the saved one), messages about catalog items name the item kind in
 * the reader's language, and a new project's board does not race its creator's language.
 */
describe('cards in the viewer language (PLQ-490)', () => {
  let t: TestApp;
  let ala: { token: string; id: string };
  let jan: { token: string; id: string };

  const inject = async <T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, token: string, payload?: unknown, locale?: string) => {
    const headers = { ...t.bearer(token), ...(locale ? { [LOCALE_HEADER]: locale } : {}) };
    const res = await t.app.inject({ method, url, headers, ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: res.json() as T, raw: res.body };
  };
  const setLocale = (token: string, locale: 'en' | 'pl' | 'system') => inject('PATCH', '/api/me/settings', token, { locale });

  beforeAll(async () => {
    t = await createTestApp({ modules: ['chat', 'tasks', 'dashboard', 'marketplace'] });
    const a = await t.login('ala@example.com', 'Ala Kowalska');
    const j = await t.login('jan@example.com', 'Jan Nowak');
    ala = { token: a.token, id: a.user.id };
    jan = { token: j.token, id: j.user.id };
    await t.db`UPDATE org_members SET role = 'admin' WHERE user_id = ${jan.id}`;
  });
  afterAll(() => t.close());

  it('writes Dashboard activity in the language of the request, else the saved one', async () => {
    await setLocale(ala.token, 'en');
    const project = (await inject<{ project: { id: string } }>('POST', '/api/projects', ala.token, { name: 'Cards' })).body.project;
    const created = await inject<{ task: Task }>('POST', '/api/tasks', ala.token, { projectId: project.id, title: 'Ship it' });
    expect(created.status, created.raw).toBe(201);
    expect((await inject('PATCH', `/api/tasks/${created.body.task.id}`, ala.token, { status: 'done' })).status).toBe(200);
    const done = (d: DashboardData) => d.activity.find((a) => a.key === `task_done:${created.body.task.id}`)?.title;
    const number = created.body.task.number;

    // the language the client shows wins (a "System" person whose browser is Polish)
    expect(done((await inject<DashboardData>('GET', '/api/dashboard', ala.token, undefined, 'pl')).body)).toBe(`Zadanie #${number} ukończone`);
    expect(done((await inject<DashboardData>('GET', '/api/dashboard', ala.token, undefined, 'en')).body)).toBe(`Task #${number} done`);
    // without it: the saved language (English for 'en', Polish for 'pl')
    expect(done((await inject<DashboardData>('GET', '/api/dashboard', ala.token)).body)).toBe(`Task #${number} done`);
    await setLocale(jan.token, 'pl');
    expect(done((await inject<DashboardData>('GET', '/api/dashboard', jan.token)).body)).toBe(`Zadanie #${number} ukończone`);
    // an unknown value is ignored
    expect(done((await inject<DashboardData>('GET', '/api/dashboard', jan.token, undefined, 'de')).body)).toBe(`Zadanie #${number} ukończone`);
  });

  it('writes Inbox titles in the viewer language', async () => {
    expect((await inject('PUT', '/api/me/features/inbox', ala.token, { enabled: true })).status).toBe(200);
    const channels = (await inject<{ channels: { id: string; name: string; isDefault?: boolean }[] }>('GET', '/api/chat/channels', ala.token)).body.channels;
    const general = channels.find((c) => c.name === 'general')!;
    expect((await inject('PUT', '/api/dashboard/inbox/drafts', ala.token, { channelId: general.id, threadId: null, body: 'half a thought' })).status).toBe(200);
    const draftTitle = async (locale: string) =>
      (await inject<InboxResponse>('GET', '/api/dashboard/inbox?filter=all', ala.token, undefined, locale)).body.items.find((i) => i.kind === 'draft')?.title;
    expect(await draftTitle('pl')).toBe('Szkic na #general');
    expect(await draftTitle('en')).toBe('Draft in #general');
  });

  it('names the kind of a catalog item in the reader language (key + params on the wire)', async () => {
    const res = await inject<{ error: { key?: string; params?: Record<string, string>; message: string } }>('POST', '/api/marketplace/installations/skill/no-such-skill/update', jan.token, {});
    expect(res.status, res.raw).toBe(404);
    expect(res.body.error).toMatchObject({ key: 'catalogItemNotInstalled', params: { itemKind: 'skill', slug: 'no-such-skill' }, message: 'Not installed: skill "no-such-skill"' });
  });

  it('seeds a new project board in the creator language even when the boards are read before the seeding is done', async () => {
    await setLocale(jan.token, 'pl');
    // a slow language lookup makes the seeding on `project.created` still run while the boards are read
    const localeOf = t.identity.localeOf.bind(t.identity);
    t.identity.localeOf = async (userId) => {
      await new Promise((r) => setTimeout(r, 300));
      return localeOf(userId);
    };
    try {
      const created = await inject<{ project: { id: string } }>('POST', '/api/projects', jan.token, { name: 'Race' });
      expect(created.status, created.raw).toBe(201);
      const boards = (await inject<{ boards: TaskBoard[] }>('GET', `/api/tasks/projects/${created.body.project.id}/boards`, jan.token)).body.boards;
      expect(boards.map((b) => b.name)).toEqual(['Główna']);
    } finally {
      t.identity.localeOf = localeOf;
    }
  });
});
