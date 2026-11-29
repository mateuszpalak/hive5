import { utimes } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Agent, AgentRunHandle, AgentsService, Attachment, Message, RunAgentOptions } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { contentDisposition, parseRange } from './attachment-routes.ts';
import { attachmentKind, likePattern } from './attachments.ts';
import { renderTranscript } from './transcript.ts';
import type { AttachmentListItem, ChannelSummary, SearchHit } from './types.ts';

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let eve: { token: string; id: string };
let general: string;
let secret: string;
let orgId: string;
const MAX = 300_000;
const prevMax = process.env['HIVE_ATTACHMENT_MAX_BYTES'];

const AGENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const runs: RunAgentOptions[] = [];

// 2×1 PNG generated with sharp in beforeAll
let PNG: Buffer;

function multipart(fields: Record<string, string>, file?: { name: string; data: Buffer; type?: string }) {
  const boundary = `----hive${Math.random().toString(16).slice(2)}`;
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  if (file) {
    parts.push(
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: ${file.type ?? 'application/octet-stream'}\r\n\r\n`),
      file.data,
      Buffer.from('\r\n'),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } };
}

async function upload(token: string, file: { name: string; data: Buffer; type?: string }, channelId?: string) {
  const body = multipart(channelId ? { channelId } : {}, file);
  const res = await t.app.inject({ method: 'POST', url: '/api/chat/attachments', headers: { ...t.bearer(token), ...body.headers }, payload: body.payload });
  return { status: res.statusCode, body: res.json() as { attachment: Attachment; error?: { code: string; message: string } } };
}

async function api<T = any>(method: string, url: string, token: string | null, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await t.app.inject({
    method: method as 'GET',
    url: url.startsWith('/api') ? url : `/api/chat${url}`,
    headers: { ...(token ? t.bearer(token) : {}), ...headers },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, body: (res.headers['content-type']?.includes('json') && res.body ? res.json() : undefined) as T, raw: res };
}

const post = (token: string, channelId: string, body: string, attachmentIds: string[], threadId?: string) =>
  api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, attachmentIds, ...(threadId ? { threadId } : {}) });

function blobPath(sha: string) {
  return join(t.config.dataDir, 'files', 'blobs', 'chat', sha.slice(0, 2), sha);
}

beforeAll(async () => {
  process.env['HIVE_ATTACHMENT_MAX_BYTES'] = String(MAX);
  const sharp = (await import('sharp')).default;
  PNG = await sharp({ create: { width: 2, height: 1, channels: 3, background: '#ff0000' } })
    .png()
    .toBuffer();
  t = await createTestApp({ modules: ['chat', 'files'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  const e = await t.login('eve@example.com', 'Ewa Obca');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  eve = { token: e.token, id: e.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const agent = { id: AGENT_ID, orgId, slug: 'analityk', name: 'Analityk', status: 'idle' } as Agent;
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    listAgents: async () => [agent],
    runAgent: async (agentId, options) => {
      runs.push(options);
      return {
        runId: crypto.randomUUID(),
        agentId,
        events: (async function* () {})(),
        onEvent: () => () => {},
        done: Promise.resolve({ runId: 'r', status: 'succeeded', result: 'OK', error: null }),
        cancel: async () => {},
      } satisfies AgentRunHandle;
    },
  };
  t.services.provide('agents', agents as AgentsService);
  const channels = (await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token)).body.channels;
  general = channels[0]!.id;
  await api('GET', '/channels', bob.token);
  await api('GET', '/channels', eve.token);
  secret = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'tajny', kind: 'private', members: [{ kind: 'user', id: bob.id }] })).body.channel.id;
});

afterAll(async () => {
  if (prevMax === undefined) delete process.env['HIVE_ATTACHMENT_MAX_BYTES'];
  else process.env['HIVE_ATTACHMENT_MAX_BYTES'] = prevMax;
  await t.close();
});

describe('upload', () => {
  it('stores the file, sniffs the type and makes a thumbnail', async () => {
    const res = await upload(ala.token, { name: '../../zrzut ekranu.txt', data: PNG, type: 'text/html' }, general);
    expect(res.status).toBe(201);
    const a = res.body.attachment;
    expect(a).toMatchObject({ name: 'zrzut ekranu.txt', mimeType: 'image/png', size: PNG.length, width: 2, height: 1 });
    expect(a.url).toBe(`/api/chat/attachments/${a.id}/zrzut%20ekranu.txt`);
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.thumbnailUrl).toBe(`${a.url}?thumb=1`);
    const thumb = await api('GET', a.thumbnailUrl!, ala.token);
    expect(thumb.status).toBe(200);
    expect(thumb.raw.headers['content-type']).toBe('image/webp');
  });

  it('rejects too large files, missing files and channels the user cannot write', async () => {
    const big = await upload(ala.token, { name: 'big.bin', data: Buffer.alloc(MAX + 1, 1) });
    expect(big.status).toBe(413);
    expect(big.body.error?.code).toBe('file_too_large');
    const fieldsOnly = multipart({ x: '1' });
    const none = await t.app.inject({ method: 'POST', url: '/api/chat/attachments', headers: { ...t.bearer(ala.token), ...fieldsOnly.headers }, payload: fieldsOnly.payload });
    expect(none.statusCode, none.body).toBe(400);
    // broken multipart body (boundary mismatch) is a client error, not a crash
    const broken = await t.app.inject({ method: 'POST', url: '/api/chat/attachments', headers: { ...t.bearer(ala.token), ...multipart({}).headers }, payload: fieldsOnly.payload });
    expect(broken.statusCode).toBe(400);
    const json = await api('POST', '/attachments', ala.token, { file: 'x' });
    expect(json.status).toBe(400);
    const denied = await upload(eve.token, { name: 'a.txt', data: Buffer.from('x') }, secret);
    expect(denied.status).toBe(404);
    const config = await api<{ maxBytes: number; perMessage: number }>('GET', '/attachments/config', ala.token);
    expect(config.body).toEqual({ maxBytes: MAX, perMessage: 10 });
  });

  it('pending uploads are visible to the uploader only and can be discarded', async () => {
    const { body } = await upload(ala.token, { name: 'szkic.txt', data: Buffer.from('szkic') });
    const a = body.attachment;
    expect((await api('GET', a.url, ala.token)).status).toBe(200);
    expect((await api('GET', a.url, bob.token)).status).toBe(404);
    expect((await api('GET', a.url, null)).status).toBe(401);
    expect((await api('DELETE', `/attachments/${a.id}`, bob.token)).status).toBe(404);
    expect((await api('DELETE', `/attachments/${a.id}`, ala.token)).status).toBe(204);
    expect((await api('GET', a.url, ala.token)).status).toBe(404);
  });
});

describe('posting and access', () => {
  it('posts a message with files only; channel readers can download', async () => {
    const f1 = (await upload(ala.token, { name: 'notatki.md', data: Buffer.from('# Plan\n\nWdrożenie w piątek, zespół kangur') }, general)).body.attachment;
    const f2 = (await upload(ala.token, { name: 'raport.pdf', data: Buffer.from('%PDF-1.4\n...') })).body.attachment;
    const res = await post(ala.token, general, '', [f1.id, f2.id]);
    expect(res.status).toBe(201);
    expect(res.body.message.attachments.map((a) => a.name)).toEqual(['notatki.md', 'raport.pdf']);
    const dl = await api('GET', f1.url, bob.token);
    expect(dl.status).toBe(200);
    expect(dl.raw.body).toContain('Wdrożenie');
    expect(dl.raw.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(dl.raw.headers['x-content-type-options']).toBe('nosniff');
    expect(dl.raw.headers['content-disposition']).toBe(contentDisposition('inline', 'notatki.md'));
    expect((await api('GET', `${f1.url}?download=1`, bob.token)).raw.headers['content-disposition']).toBe(contentDisposition('attachment', 'notatki.md'));
    const pdf = await api('GET', f2.url, eve.token);
    expect(pdf.raw.headers['content-disposition']).toMatch(/^inline;/);
    expect(pdf.raw.headers['content-security-policy']).toBeUndefined();
    expect(pdf.raw.headers['x-content-type-options']).toBe('nosniff');
    // the same upload cannot be attached twice, nor by someone else
    expect((await post(ala.token, general, 'again', [f1.id])).status).toBe(400);
    const bobs = (await upload(bob.token, { name: 'b.txt', data: Buffer.from('b') })).body.attachment;
    expect((await post(ala.token, general, 'cudzy', [bobs.id])).status).toBe(400);
    // upload meant for another channel
    const forSecret = (await upload(ala.token, { name: 's.txt', data: Buffer.from('s') }, secret)).body.attachment;
    expect((await post(ala.token, general, 'zły kanał', [forSecret.id])).status).toBe(400);
    expect((await post(ala.token, secret, 'dobry kanał', [forSecret.id])).status).toBe(201);
    // empty message without files is still rejected
    expect((await post(ala.token, general, '  ', [])).status).toBe(400);
  });

  it('private channel files: members only; removal revokes access', async () => {
    const f = (await upload(ala.token, { name: 'plan.txt', data: Buffer.from('tajny plan') }, secret)).body.attachment;
    const msg = (await post(ala.token, secret, 'plan', [f.id])).body.message;
    expect((await api('GET', f.url, bob.token)).status).toBe(200);
    expect((await api('GET', f.url, eve.token)).status).toBe(404);
    expect((await api('POST', `/attachments/${f.id}/link`, eve.token, {})).status).toBe(404);
    expect((await api('GET', `/messages/${msg.id}`, eve.token)).status).toBe(404);
    await api('DELETE', `/channels/${secret}/members/user/${bob.id}`, ala.token);
    expect((await api('GET', f.url, bob.token)).status).toBe(404);
    await api('POST', `/channels/${secret}/members`, ala.token, { members: [{ kind: 'user', id: bob.id }] });
    expect((await api('GET', f.url, bob.token)).status).toBe(200);
  });

  it('signed links work without a session and only for that file', async () => {
    const f = (await upload(ala.token, { name: 'zdj.png', data: PNG }, secret)).body.attachment;
    await post(ala.token, secret, 'zdjęcie', [f.id]);
    const link = await api<{ url: string; expiresAt: string }>('POST', `/attachments/${f.id}/link`, bob.token, { download: true });
    expect(link.status).toBe(200);
    const url = new URL(link.body.url);
    expect(url.searchParams.get('download')).toBe('1');
    const anon = await api('GET', `${url.pathname}${url.search}`, null);
    expect(anon.status).toBe(200);
    expect(anon.raw.headers['content-disposition']).toMatch(/^attachment;/);
    expect(anon.raw.rawPayload.equals(PNG)).toBe(true);
    const other = (await upload(ala.token, { name: 'inny.txt', data: Buffer.from('x') }, secret)).body.attachment;
    expect((await api('GET', `${other.url}${url.search}`, null)).status).toBe(401);
    url.searchParams.set('sig', 'AAAA');
    expect((await api('GET', `${url.pathname}${url.search}`, null)).status).toBe(401);
  });

  it('serves ranges, ETags and never renders active content', async () => {
    const html = (await upload(ala.token, { name: 'strona', data: Buffer.from('<!doctype html><script>alert(1)</script>') }, general)).body.attachment;
    expect(html.mimeType).toBe('text/html');
    await post(ala.token, general, 'html', [html.id]);
    const res = await api('GET', html.url, bob.token);
    expect(res.raw.headers['content-type']).toBe('application/octet-stream');
    expect(res.raw.headers['content-disposition']).toMatch(/^attachment;/);
    expect(res.raw.headers['content-security-policy']).toContain('sandbox');
    const part = await api('GET', html.url, bob.token, undefined, { range: 'bytes=2-8' });
    expect(part.status).toBe(206);
    expect(part.raw.body).toBe('doctype');
    expect(part.raw.headers['content-range']).toBe(`bytes 2-8/${html.size}`);
    expect((await api('GET', html.url, bob.token, undefined, { range: 'bytes=9999-' })).status).toBe(416);
    const cached = await api('GET', html.url, bob.token, undefined, { 'if-none-match': `"${html.sha256}"` });
    expect(cached.status).toBe(304);
  });
});

describe('deleting', () => {
  it('deleting the message removes access and unreferenced bytes', async () => {
    const data = Buffer.from(`unikalna treść ${crypto.randomUUID()}`);
    const f = (await upload(ala.token, { name: 'kasuj.txt', data }, general)).body.attachment;
    const msg = (await post(ala.token, general, 'do usunięcia', [f.id])).body.message;
    const old = new Date(Date.now() - 120_000);
    await utimes(blobPath(f.sha256!), old, old);
    expect((await api('DELETE', `/messages/${msg.id}`, ala.token)).status).toBe(204);
    expect((await api('GET', f.url, ala.token)).status).toBe(404);
    expect((await api('GET', f.url, bob.token)).status).toBe(404);
    expect(await t.services.files.has('chat', f.sha256!)).toBe(false);
    const list = await api<{ attachments: AttachmentListItem[] }>('GET', '/attachments?q=kasuj', ala.token);
    expect(list.body.attachments).toEqual([]);
  });

  it('keeps bytes shared with another live attachment', async () => {
    const data = Buffer.from('wspólna treść pliku');
    const a = (await upload(ala.token, { name: 'a.txt', data }, general)).body.attachment;
    const b = (await upload(bob.token, { name: 'b.txt', data }, general)).body.attachment;
    expect(a.sha256).toBe(b.sha256);
    const m = (await post(ala.token, general, 'a', [a.id])).body.message;
    await post(bob.token, general, 'b', [b.id]);
    const old = new Date(Date.now() - 120_000);
    await utimes(blobPath(a.sha256!), old, old);
    await api('DELETE', `/messages/${m.id}`, ala.token);
    expect((await api('GET', b.url, ala.token)).status).toBe(200);
  });

  it('gc drops expired pending uploads and stray blobs', async () => {
    const f = (await upload(ala.token, { name: 'porzucony.txt', data: Buffer.from(`porzucony ${crypto.randomUUID()}`) })).body.attachment;
    await t.db`UPDATE chat_attachments SET created_at = now() - interval '2 days' WHERE id = ${f.id}`;
    const stray = await t.services.files.write(
      'chat',
      (async function* () {
        yield Buffer.from(`stray ${crypto.randomUUID()}`);
      })(),
      { name: 's.txt' },
    );
    const old = new Date(Date.now() - 2 * 3600_000);
    await utimes(blobPath(f.sha256!), old, old);
    await utimes(blobPath(stray.sha256), old, old);
    const { chat } = t.services;
    expect(await chat.getAttachment!(f.id)).not.toBeNull();
    const svc = chat as unknown as { attachments: { gc(): Promise<{ orphans: number; blobs: number }> } };
    const r = await svc.attachments.gc();
    expect(r.orphans).toBeGreaterThanOrEqual(1);
    expect(r.blobs).toBeGreaterThanOrEqual(1);
    expect(await chat.getAttachment!(f.id)).toBeNull();
    expect(await t.services.files.has('chat', stray.sha256)).toBe(false);
  });
});

describe('search, files browser, threads', () => {
  it('finds messages by attachment name and text content', async () => {
    const f = (await upload(ala.token, { name: 'harmonogram-wdrożenia.txt', data: Buffer.from('Migracja bazy zaplanowana na czwartek, odpowiedzialny: pingwin') }, general)).body.attachment;
    const m = (await post(ala.token, general, 'w załączniku', [f.id])).body.message;
    const byName = await api<{ results: SearchHit[] }>('GET', `/search?q=${encodeURIComponent('harmonogram')}`, bob.token);
    expect(byName.body.results.map((r) => r.message.id)).toContain(m.id);
    const byContent = await api<{ results: SearchHit[] }>('GET', '/search?q=pingwin', bob.token);
    const hit = byContent.body.results.find((r) => r.message.id === m.id);
    expect(hit?.matchedAttachmentIds).toEqual([f.id]);
    expect(hit?.message.attachments[0]?.name).toBe('harmonogram-wdrożenia.txt');
  });

  it('lists files of readable channels with filters', async () => {
    const all = await api<{ attachments: AttachmentListItem[]; hasMore: boolean }>('GET', '/attachments?limit=100', eve.token);
    expect(all.status).toBe(200);
    expect(all.body.attachments.every((i) => i.channel.id === general)).toBe(true);
    const mine = await api<{ attachments: AttachmentListItem[] }>('GET', '/attachments?limit=100', bob.token);
    expect(mine.body.attachments.some((i) => i.channel.id === secret)).toBe(true);
    const images = await api<{ attachments: AttachmentListItem[] }>('GET', '/attachments?kind=image', bob.token);
    expect(images.body.attachments.length).toBeGreaterThan(0);
    expect(images.body.attachments.every((i) => i.kind === 'image')).toBe(true);
    const q = await api<{ attachments: AttachmentListItem[] }>('GET', `/attachments?q=${encodeURIComponent('raport')}`, bob.token);
    expect(q.body.attachments.map((i) => i.attachment.name)).toContain('raport.pdf');
    const pct = await api<{ attachments: AttachmentListItem[] }>('GET', `/attachments?q=${encodeURIComponent('%')}`, bob.token);
    expect(pct.body.attachments).toEqual([]);
    const page = await api<{ attachments: AttachmentListItem[]; hasMore: boolean }>('GET', '/attachments?limit=1', bob.token);
    expect(page.body.hasMore).toBe(true);
    const next = await api<{ attachments: AttachmentListItem[] }>('GET', `/attachments?limit=1&before=${encodeURIComponent(page.body.attachments[0]!.postedAt)}`, bob.token);
    expect(next.body.attachments[0]?.attachment.id).not.toBe(page.body.attachments[0]!.attachment.id);
  });

  it('thread replies carry attachments', async () => {
    const root = (await post(ala.token, general, 'wątek', [])).body.message;
    const f = (await upload(bob.token, { name: 'odp.txt', data: Buffer.from('odpowiedź') }, general)).body.attachment;
    const reply = await post(bob.token, general, '', [f.id], root.id);
    expect(reply.status).toBe(201);
    const thread = await api<{ replies: Message[] }>('GET', `/messages/${root.id}/thread`, ala.token);
    expect(thread.body.replies[0]?.attachments.map((a) => a.id)).toEqual([f.id]);
  });
});

describe('agents', () => {
  it('passes attachments to the agent run: text inlined, others as run attachments', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel.id;
    const txt = (await upload(ala.token, { name: 'błąd.log', data: Buffer.from('TypeError: x is undefined\n  at main.ts:12') }, dm)).body.attachment;
    const img = (await upload(ala.token, { name: 'ekran.png', data: PNG }, dm)).body.attachment;
    runs.length = 0;
    await post(ala.token, dm, 'co tu jest nie tak?', [txt.id, img.id]);
    await t.bus.idle();
    await expect.poll(() => runs.length).toBeGreaterThan(0);
    const run = runs[0]!;
    expect(run.prompt).toContain('TypeError: x is undefined');
    expect(run.prompt).toContain('Pozostałe załączniki tej wiadomości: ekran.png.');
    expect(run.attachments?.map((a) => a.id)).toEqual([txt.id, img.id]);
    expect(run.context?.['inlinedAttachmentIds']).toEqual([txt.id]);
    // the agents module reads the bytes through the chat service
    const read = await t.services.chat.readAttachment!(img.id);
    expect(Buffer.from(read!.data).equals(PNG)).toBe(true);
    expect(read!.attachment.channelId).toBe(dm);
  });
});

describe('helpers', () => {
  it('formats Content-Disposition, parses ranges, classifies kinds', () => {
    expect(contentDisposition('inline', 'zażółć "x".pdf')).toBe(`inline; filename="za____ _x_.pdf"; filename*=UTF-8''za%C5%BC%C3%B3%C5%82%C4%87%20%22x%22.pdf`);
    expect(parseRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
    expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseRange('bytes=50-', 100)).toEqual({ start: 50, end: 99 });
    expect(parseRange('bytes=0-1,5-6', 100)).toBeNull();
    expect(parseRange('bytes=100-', 100)).toBe('invalid');
    expect(attachmentKind('image/png')).toBe('image');
    expect(attachmentKind('application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe('document');
    expect(attachmentKind('application/zip')).toBe('other');
    expect(likePattern('50%_a\\b')).toBe('%50\\%\\_a\\\\b%');
  });

  it('renders attachments in transcripts', () => {
    const base = { channelId: 'c', threadId: null, mentions: [], reactions: [], replyCount: 0, metadata: {}, editedAt: null, deletedAt: null, createdAt: '2026-01-01T10:00:00Z' };
    const att = (name: string) => ({ id: name, name, mimeType: 'text/plain', size: 1, url: '' });
    const md = renderTranscript(
      [
        { ...base, id: '1', author: { kind: 'user', id: 'u' }, body: 'zobacz', attachments: [att('a.txt')] },
        { ...base, id: '2', author: { kind: 'user', id: 'u' }, body: '', attachments: [att('b.png'), att('c.pdf')] },
      ],
      { nameOf: () => 'Ala', timeZone: 'UTC' },
    );
    expect(md).toBe('**Ala** (2026-01-01 10:00): zobacz\n    📎 a.txt\n**Ala** (10:00): 📎 b.png, c.pdf');
  });
});
