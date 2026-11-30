import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { apiErrorBodyStrictSchema, SERVER_MESSAGES_EN, type Message, type HiveNotification, type Task, type TaskBoard, type TaskColumn } from '@hive/contracts';
import { HttpError, notFound, toApiError } from '../src/core/errors.ts';
import { createTestApp, type TestApp } from './helpers.ts';

/**
 * PLQ-485 (D42): what the server says to people follows their language. API errors carry a message
 * key (the web translates it), notifications are rendered in the recipient's language, system chat
 * messages store their key for every reader, seeded names follow the creating person.
 */

const SRC = join(import.meta.dirname, '../src');

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'test' ? [] : sourceFiles(path);
    return name.endsWith('.ts') && !name.endsWith('.test.ts') ? [path] : [];
  });
}

describe('API error messages have keys (PLQ-485)', () => {
  it('no error helper gets a hand-written message: new messages go into the catalog (sm)', () => {
    // a literal first argument: '…' or `…` (templates made of other values only, listed below, are allowed)
    const literal = /\b(?:badRequest|unauthorized|forbidden|notFound|conflict)\(\s*(['`])((?:(?!\1)[^\\]|\\.)*)\1|new HttpError\([^,]+,[^,]+,\s*(['`])((?:(?!\3)[^\\]|\\.)*)\3/g;
    // built from marketplace kind labels or validation issues (English data, not our sentences)
    const allowed = [/^Item not found: \$\{KIND_LABEL/, /^The \$\{KIND_LABEL/, /^Cannot uninstall; it is used by/, /^automation\.json: \$\{/, /^Invalid manifest: \$\{/, /^\$\{support\.reason\}/];
    const found: string[] = [];
    for (const file of sourceFiles(SRC)) {
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(literal)) {
        const text = m[2] ?? m[4] ?? '';
        if (!allowed.some((re) => re.test(text))) found.push(`${relative(SRC, file)}: ${text}`);
      }
    }
    expect(found).toEqual([]);
  });

  it('sends the key, its params and the English text', () => {
    expect(toApiError(notFound(), { exposeInternal: false }).body).toEqual({ error: { code: 'not_found', message: 'Not found', key: 'notFound' } });
    const err = new HttpError(409, 'conflict', { key: 'channelAlreadyExists', params: { name: 'ops' } });
    expect(err.message).toBe('Channel #ops already exists');
    expect(toApiError(err, { exposeInternal: false }).body).toEqual({ error: { code: 'conflict', message: 'Channel #ops already exists', key: 'channelAlreadyExists', params: { name: 'ops' } } });
    // text the server does not own (an upstream error) has no key
    expect(toApiError(new HttpError(400, 'bad_request', 'upstream said no'), { exposeInternal: false }).body).toEqual({ error: { code: 'bad_request', message: 'upstream said no' } });
    // framework and unexpected errors have keys too
    expect(toApiError(Object.assign(new Error('x'), { statusCode: 413 }), { exposeInternal: false }).body.error).toMatchObject({ key: 'requestTooLarge' });
    expect(toApiError(new Error('boom'), { exposeInternal: false }).body.error).toEqual({ code: 'internal', message: 'Server error', key: 'serverError' });
  });
});

describe('server messages in the person language (PLQ-485)', () => {
  let t: TestApp;
  let ala: { token: string; id: string };
  let jan: { token: string; id: string };
  let orgId: string;

  const inject = async <T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, token: string, payload?: unknown) => {
    const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: res.json() as T, raw: res.body };
  };
  const setLocale = (token: string, locale: 'en' | 'pl' | 'system') => inject('PATCH', '/api/me/settings', token, { locale });

  beforeAll(async () => {
    t = await createTestApp({ modules: ['chat', 'tasks'] });
    const a = await t.login('ala@example.com', 'Ala Kowalska');
    const j = await t.login('jan@example.com', 'Jan Nowak');
    ala = { token: a.token, id: a.user.id };
    jan = { token: j.token, id: j.user.id };
    orgId = (await t.db<{ id: string }[]>`SELECT org_id AS id FROM org_members WHERE user_id = ${ala.id}`)[0]!.id;
    await t.db`UPDATE org_members SET role = 'admin' WHERE user_id = ${jan.id}`;
  });
  afterAll(() => t.close());

  it('an API error is the same English text with its key for everybody (the web translates it)', async () => {
    await setLocale(jan.token, 'pl');
    const res = await inject<unknown>('GET', '/api/tasks/00000000-0000-4000-8000-000000000000', jan.token);
    expect(res.status).toBe(404);
    const body = apiErrorBodyStrictSchema.parse(res.body);
    expect(body.error).toMatchObject({ code: 'not_found', key: 'taskNotFound', message: SERVER_MESSAGES_EN.taskNotFound });
  });

  it('seeds a new project board and columns in the creator language (English by default)', async () => {
    await setLocale(ala.token, 'en');
    await setLocale(jan.token, 'pl');
    const en = await inject<{ project: { id: string } }>('POST', '/api/projects', ala.token, { name: 'Shop EN' });
    const pl = await inject<{ project: { id: string } }>('POST', '/api/projects', jan.token, { name: 'Shop PL' });
    expect(en.status, en.raw).toBe(201);
    expect(pl.status, pl.raw).toBe(201);
    const boardOf = async (projectId: string) => (await inject<{ boards: TaskBoard[] }>('GET', `/api/tasks/projects/${projectId}/boards`, ala.token)).body.boards;
    const columnsOf = async (projectId: string) => (await inject<{ columns: TaskColumn[] }>('GET', `/api/tasks/projects/${projectId}/columns`, ala.token)).body.columns;
    expect((await boardOf(en.body.project.id)).map((b) => [b.name, b.slug])).toEqual([['Main', 'glowna']]);
    expect((await boardOf(pl.body.project.id)).map((b) => [b.name, b.slug])).toEqual([['Główna', 'glowna']]);
    expect((await columnsOf(en.body.project.id)).map((c) => c.name)).toEqual(['Backlog', 'To do', 'In progress', 'In review', 'Done']);
    expect((await columnsOf(pl.body.project.id)).map((c) => c.name)).toEqual(['Backlog', 'Do zrobienia', 'W toku', 'W przeglądzie', 'Gotowe']);
    // the keys stay the same, whatever the names
    expect((await columnsOf(pl.body.project.id)).map((c) => c.key)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
  });

  it('sends a notification in the recipient language', async () => {
    await setLocale(ala.token, 'system');
    await setLocale(jan.token, 'pl');
    const project = (await inject<{ project: { id: string } }>('POST', '/api/projects', ala.token, { name: 'Notify' })).body.project;
    const heard: HiveNotification[] = [];
    const off = t.bus.on('notification', (p) => void heard.push(p.notification));
    try {
      const toJan = await inject<{ task: Task }>('POST', '/api/tasks', ala.token, { projectId: project.id, title: 'Fix login', assignee: { kind: 'user', id: jan.id } });
      expect(toJan.status, toJan.raw).toBe(201);
      const toAla = await inject<{ task: Task }>('POST', '/api/tasks', jan.token, { projectId: project.id, title: 'Fix logout', assignee: { kind: 'user', id: ala.id } });
      expect(toAla.status, toAla.raw).toBe(201);
      await expect.poll(() => heard.length).toBeGreaterThanOrEqual(2);
      expect(heard.find((n) => n.link === `/tasks/${toJan.body.task.id}`)?.title).toBe('Przypisano ci zadanie');
      // 'system' is English on the server (the browser language is unknown there)
      expect(heard.find((n) => n.link === `/tasks/${toAla.body.task.id}`)?.title).toBe('You were assigned a task');
    } finally {
      off();
    }
  });

  it('stores the key of a system chat message so each reader sees it in their language', async () => {
    const created = await inject<{ channel: { id: string } }>('POST', '/api/chat/channels', ala.token, { name: 'to-archive', kind: 'public' });
    expect(created.status, created.raw).toBe(201);
    expect((await inject('PATCH', `/api/chat/channels/${created.body.channel.id}`, ala.token, { archived: true })).status).toBe(200);
    const { messages } = (await inject<{ messages: Message[] }>('GET', `/api/chat/channels/${created.body.channel.id}/messages`, ala.token)).body;
    const notice = messages.find((m) => m.author.kind === 'system')!;
    expect(notice.body).toBe('Ala Kowalska archived the channel. It can still be read and searched.');
    expect(notice.metadata).toMatchObject({ kind: 'channel_archived', i18n: { key: 'notice.channelArchived', params: { name: 'Ala Kowalska' } } });
  });

  it('creates the default channel #general with a topic in the creating person language', async () => {
    const [general] = await t.db<{ name: string; topic: string }[]>`SELECT name, topic FROM chat_channels WHERE org_id = ${orgId} AND is_default`;
    // the org was created by the first login, before anybody chose a language: English
    expect(general).toEqual({ name: 'general', topic: 'General conversations of the whole team' });
    // a missing default channel is created again in the language of the person who needs it
    await t.db`DELETE FROM chat_channels WHERE org_id = ${orgId} AND is_default`;
    await setLocale(jan.token, 'pl');
    expect((await inject('GET', '/api/chat/channels', jan.token)).status).toBe(200);
    const [again] = await t.db<{ name: string; topic: string }[]>`SELECT name, topic FROM chat_channels WHERE org_id = ${orgId} AND is_default`;
    expect(again).toEqual({ name: 'general', topic: 'Ogólne rozmowy całego zespołu' });
  });
});
