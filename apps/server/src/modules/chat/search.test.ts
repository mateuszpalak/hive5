import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Attachment, Message } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { ChannelSummary, SearchHit } from './types.ts';

/** Search operators (from:, in:, has:, is:, before:/after:/on:) of GET /api/chat/search. */

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let eve: { token: string; id: string };
let general: string;
let secret: string;
let dm: string;
let PNG: Buffer;

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const post = async (token: string, channelId: string, body: string, extra: Record<string, unknown> = {}) =>
  (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, ...extra })).body.message;

async function search(token: string, query: Record<string, string>): Promise<SearchHit[]> {
  const res = await api<{ results: SearchHit[] }>('GET', `/search?${new URLSearchParams(query).toString()}`, token);
  expect(res.status).toBe(200);
  return res.body.results;
}
const bodies = (hits: SearchHit[]) => hits.map((h) => h.message.body).sort();

async function upload(token: string, channelId: string, file: { name: string; data: Buffer; type: string }): Promise<Attachment> {
  const boundary = '----hivesearch';
  const payload = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="channelId"\r\n\r\n${channelId}\r\n`),
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type}\r\n\r\n`),
    file.data,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const res = await t.app.inject({ method: 'POST', url: '/api/chat/attachments', headers: { ...t.bearer(token), 'content-type': `multipart/form-data; boundary=${boundary}` }, payload });
  expect(res.statusCode).toBe(201);
  return (res.json() as { attachment: Attachment }).attachment;
}

beforeAll(async () => {
  const sharp = (await import('sharp')).default;
  PNG = await sharp({ create: { width: 2, height: 1, channels: 3, background: '#00ff00' } })
    .png()
    .toBuffer();
  t = await createTestApp({ modules: ['chat', 'files'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  const e = await t.login('eve@example.com', 'Ewa Admin');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  eve = { token: e.token, id: e.user.id };

  general = (
    await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, {
      name: 'operatory',
      members: [
        { kind: 'user', id: bob.id },
        { kind: 'user', id: eve.id },
      ],
    })
  ).body.channel.id;
  secret = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'operatory-tajny', kind: 'private' })).body.channel.id;
  dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'user', id: bob.id }] })).body.channel.id;

  await post(ala.token, general, 'zetka raport zobacz https://example.com/raport');
  await post(bob.token, general, 'zetka raport bez linku, pyta @ala');
  const root = await post(ala.token, general, 'zetka wątek o budżecie');
  await post(bob.token, general, 'zetka odpowiedź w wątku', { threadId: root.id });
  const file = await upload(ala.token, general, { name: 'notatki.txt', data: Buffer.from('treść notatek'), type: 'text/plain' });
  await post(ala.token, general, 'zetka plik z notatkami', { attachmentIds: [file.id] });
  const img = await upload(ala.token, general, { name: 'zrzut.png', data: PNG, type: 'image/png' });
  await post(ala.token, general, 'zetka zrzut ekranu', { attachmentIds: [img.id] });
  await post(ala.token, secret, 'zetka tajny raport https://tajne.example.com');
  await post(ala.token, dm, 'zetka prywatna wiadomość do Boba');

  // a task confirmation in the thread of a message (what „Utwórz zadanie” posts)
  const tasky = await post(ala.token, general, 'zetka trzeba to naprawić');
  await t.db`
    INSERT INTO chat_messages (org_id, channel_id, thread_id, author_kind, body, metadata)
    SELECT org_id, channel_id, id, 'system', '📋 utworzono zadanie', '{"kind":"task_created"}'::jsonb FROM chat_messages WHERE id = ${tasky.id}`;
});

afterAll(() => t?.close());

describe('chat search operators', () => {
  it('filters by author (from:) — people widen, other filters narrow', async () => {
    expect(bodies(await search(ala.token, { q: 'zetka raport', from: `user:${bob.id}` }))).toEqual(['zetka raport bez linku, pyta @[Ala Kowalska](user:' + ala.id + ')']);
    const both = await search(ala.token, { q: 'zetka raport', from: `user:${bob.id},user:${ala.id}` });
    expect(both).toHaveLength(3);
  });

  it('filters by conversation (in:), DMs included, without widening access', async () => {
    expect(bodies(await search(bob.token, { q: 'zetka', in: dm }))).toEqual(['zetka prywatna wiadomość do Boba']);
    // eve is not in the DM nor the private channel: in: does not reveal them
    expect(await search(eve.token, { q: 'zetka', in: `${dm},${secret}` })).toEqual([]);
    expect((await search(ala.token, { q: 'zetka', in: secret })).map((h) => h.channel.id)).toEqual([secret]);
  });

  it('has:link, has:plik, has:obraz, has:wzmianka, has:zadanie — as params or typed into q', async () => {
    expect(bodies(await search(ala.token, { q: 'zetka has:link' }))).toEqual(['zetka raport zobacz https://example.com/raport', 'zetka tajny raport https://tajne.example.com']);
    expect(bodies(await search(bob.token, { q: 'zetka', has: 'link' }))).toEqual(['zetka raport zobacz https://example.com/raport']);
    expect(bodies(await search(ala.token, { q: 'zetka', has: 'plik' }))).toEqual(['zetka plik z notatkami', 'zetka zrzut ekranu']);
    expect(bodies(await search(ala.token, { q: 'zetka', has: 'obraz' }))).toEqual(['zetka zrzut ekranu']);
    expect((await search(ala.token, { q: 'zetka', has: 'wzmianka' })).map((h) => h.message.author.id)).toEqual([bob.id]);
    expect(bodies(await search(ala.token, { q: 'zetka ma:zadanie' }))).toEqual(['zetka trzeba to naprawić']);
    expect(await search(ala.token, { q: 'zetka', has: 'plik,link' })).toEqual([]);
  });

  it('is:wątek and is:nieprzeczytane', async () => {
    expect(bodies(await search(ala.token, { q: 'zetka', is: 'wątek' }))).toEqual(['zetka odpowiedź w wątku', 'zetka wątek o budżecie']);
    // eve never opened #operatory: every message of others in it is unread; after reading none
    const unread = await search(eve.token, { q: 'zetka', is: 'nieprzeczytane' });
    expect(unread.length).toBeGreaterThan(3);
    expect(unread.every((h) => h.channel.id === general && !h.message.threadId)).toBe(true);
    await api('POST', `/channels/${general}/read`, eve.token, {});
    expect(await search(eve.token, { q: 'zetka', is: 'nieprzeczytane' })).toEqual([]);
  });

  it('dates: after / before / on as instants or Polish values in q', async () => {
    const all = await search(ala.token, { q: 'zetka' });
    expect(all.length).toBeGreaterThan(5);
    expect(await search(ala.token, { q: 'zetka', before: '2020-01-01T00:00:00Z' })).toEqual([]);
    expect(await search(ala.token, { q: 'zetka', after: new Date(Date.now() - 3600_000).toISOString() })).toHaveLength(all.length);
    expect(await search(ala.token, { q: 'zetka po:wczoraj' })).toHaveLength(all.length);
    expect(await search(ala.token, { q: 'zetka przed:01.01.2020' })).toEqual([]);
    // an empty window answers with nothing instead of an error
    expect(await search(ala.token, { q: 'zetka', after: '2026-02-01T00:00:00Z', before: '2026-01-01T00:00:00Z' })).toEqual([]);
  });

  it('filters alone (no words) list the newest matching messages; exclusions and phrases still work', async () => {
    const mine = await search(ala.token, { q: '', from: `user:${bob.id}`, in: general });
    expect(mine.length).toBe(2);
    expect(new Date(mine[0]!.message.createdAt) >= new Date(mine[1]!.message.createdAt)).toBe(true);
    expect(mine[0]!.snippet).not.toContain('<mark>');
    expect(bodies(await search(ala.token, { q: 'zetka raport -linku' }))).toHaveLength(2);
    expect(bodies(await search(ala.token, { q: '"o budżecie"' }))).toEqual(['zetka wątek o budżecie']);
    expect(await search(ala.token, { q: '' })).toEqual([]);
  });

  it('rejects malformed filters', async () => {
    expect((await api('GET', '/search?q=x&has=nic', ala.token)).status).toBe(400);
    expect((await api('GET', '/search?q=x&from=robot:1', ala.token)).status).toBe(400);
  });
});
