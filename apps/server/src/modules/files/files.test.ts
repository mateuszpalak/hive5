import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm, stat, symlink, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Attachment } from '@hive/contracts';
import { filesLimitsFromEnv } from './config.ts';
import { fenceFor, prepareRunInput, TEXT_INLINE_MAX_BYTES } from './run-input.ts';
import { Files } from './service.ts';
import { UrlSigner } from './signing.ts';
import { BlobStore, FileTooLargeError, loadSharp } from './store.ts';

let root: string;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-files-'));
});
afterAll(() => rm(root, { recursive: true, force: true }));

const chunks = (...parts: (string | Buffer)[]) => Readable.from(parts.map((p) => (typeof p === 'string' ? Buffer.from(p) : p)));
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

describe('BlobStore', () => {
  it('streams, hashes, deduplicates and sniffs', async () => {
    const store = new BlobStore(root);
    const a = await store.write('chat', chunks('hello ', 'world'), { name: 'a.txt', maxBytes: 100 });
    expect(a).toMatchObject({ sha256: sha('hello world'), size: 11, mimeType: 'text/plain', width: null });
    expect(a.head.toString()).toBe('hello world');
    expect(a.textPreview).toBe('hello world');
    const path = store.blobPath('chat', a.sha256);
    expect(path.startsWith(join(root, 'blobs', 'chat'))).toBe(true);
    expect(await readFile(path, 'utf8')).toBe('hello world');
    const b = await store.write('chat', chunks('hello world'), { name: 'b.md', maxBytes: 100 });
    expect(b.sha256).toBe(a.sha256);
    expect(b.mimeType).toBe('text/markdown');
    expect(await store.list('chat')).toEqual([a.sha256]);
  });

  it('rejects oversized uploads and leaves no partial file', async () => {
    const store = new BlobStore(root);
    await expect(store.write('chat', chunks('x'.repeat(60), 'y'.repeat(60)), { name: 'big.bin', maxBytes: 100 })).rejects.toBeInstanceOf(FileTooLargeError);
    expect(await store.list('chat')).not.toContain(sha('x'.repeat(60) + 'y'.repeat(60)));
    expect(await store.cleanTmp(0)).toBe(0);
  });

  it('refuses invalid namespaces and digests (no path traversal)', async () => {
    const store = new BlobStore(root);
    expect(() => store.blobPath('../etc', 'a'.repeat(64))).toThrow();
    expect(() => store.blobPath('chat', '../../etc/passwd')).toThrow();
    await expect(store.write('Chat/..', chunks('x'), { name: 'x', maxBytes: 10 })).rejects.toThrow();
  });

  it('keeps recently re-uploaded blobs when removing with minAgeMs', async () => {
    const store = new BlobStore(root);
    const w = await store.write('chat', chunks('to remove'), { name: 'r.txt', maxBytes: 100 });
    expect(await store.remove('chat', w.sha256, { minAgeMs: 60_000 })).toBe(false);
    const old = new Date(Date.now() - 120_000);
    await utimes(store.blobPath('chat', w.sha256), old, old);
    expect(await store.remove('chat', w.sha256, { minAgeMs: 60_000 })).toBe(true);
    expect(await store.has('chat', w.sha256)).toBe(false);
  });

  it('creates image thumbnails and dimensions with sharp', async () => {
    const sharp = await loadSharp();
    if (!sharp) return;
    const png = await sharp({ create: { width: 1200, height: 600, channels: 3, background: '#3366ff' } })
      .png()
      .toBuffer();
    const store = new BlobStore(root);
    const w = await store.write('chat', chunks(png), { name: 'zrzut.png', maxBytes: 10_000_000 });
    expect(w).toMatchObject({ mimeType: 'image/png', width: 1200, height: 600 });
    const thumb = await store.thumbnail('chat', w.sha256);
    expect(thumb).toBeTruthy();
    const meta = await sharp(thumb!).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(480);
    expect(meta.height).toBe(240);
    const t = await store.write('chat', chunks('plain'), { name: 'p.txt', maxBytes: 100 });
    expect(await store.thumbnail('chat', t.sha256)).toBeNull();
  });
});

describe('UrlSigner', () => {
  it('signs paths with expiry', () => {
    let now = 1_700_000_000_000;
    const s = new UrlSigner('secret', { now: () => now });
    const { url, expiresAt } = s.sign('/api/chat/attachments/1/a.png', { ttlSeconds: 60 });
    expect(expiresAt).toBe(new Date(now + 60_000).toISOString());
    const q = Object.fromEntries(new URL(url, 'http://x').searchParams);
    expect(s.verify('/api/chat/attachments/1/a.png', q)).toBe(true);
    expect(s.verify('/api/chat/attachments/2/a.png', q)).toBe(false);
    expect(new UrlSigner('other', { now: () => now }).verify('/api/chat/attachments/1/a.png', q)).toBe(false);
    expect(s.verify('/api/chat/attachments/1/a.png', { ...q, exp: String(Number(q['exp']) + 1) })).toBe(false);
    now += 61_000;
    expect(s.verify('/api/chat/attachments/1/a.png', q)).toBe(false);
    expect(() => s.sign('relative')).toThrow();
  });
});

describe('limits', () => {
  it('reads env with bounds', () => {
    expect(filesLimitsFromEnv({}).maxBytes).toBe(25 * 1024 * 1024);
    expect(filesLimitsFromEnv({ HIVE_ATTACHMENT_MAX_BYTES: '1000', HIVE_ATTACHMENT_URL_TTL_S: '5' })).toMatchObject({ maxBytes: 1000, signedUrlTtlSeconds: 10 });
    expect(filesLimitsFromEnv({ HIVE_ATTACHMENT_MAX_BYTES: 'abc' }).maxBytes).toBe(25 * 1024 * 1024);
  });
});

describe('prepareRunInput', () => {
  const att = (id: string, name: string, mimeType: string, size: number): Attachment => ({ id, name, mimeType, size, url: `/api/chat/attachments/${id}/${name}` });
  const blobs = new Map<string, Uint8Array>();
  const read = async (id: string) => (blobs.has(id) ? { data: blobs.get(id)! } : null);

  it('writes attachments into the workspace even when .hive is a link to somewhere else', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'hive-ws-'));
    const outside = await mkdtemp(join(tmpdir(), 'hive-outside-'));
    await symlink(outside, join(ws, '.hive'));
    blobs.set('l', Buffer.from('%PDF-1.4 linked'));
    const input = await prepareRunInput(read, { runId: 'run-9', workspaceDir: ws, attachments: [att('l', 'doc.pdf', 'application/pdf', 15)] });
    expect(input.files.map((f) => f.relativePath)).toEqual(['.hive/attachments/run-9/doc.pdf']);
    expect(await readFile(join(ws, '.hive', 'attachments', 'run-9', 'doc.pdf'), 'utf8')).toBe('%PDF-1.4 linked');
    expect(await readdir(outside)).toEqual([]);
    await rm(ws, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  });

  it('inlines text, passes images, writes other files into the workspace', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'hive-ws-'));
    blobs.set('t', Buffer.from('line 1\n```\ncode\n```'));
    blobs.set('i', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    blobs.set('p', Buffer.from('%PDF-1.4 ...'));
    blobs.set('p2', Buffer.from('%PDF-1.4 other'));
    const input = await prepareRunInput(read, {
      runId: 'run-1',
      workspaceDir: ws,
      supportsImages: true,
      attachments: [
        att('t', 'note.md', 'text/markdown', 18),
        att('i', 'ekran.png', 'image/png', 4),
        att('p', '../../report.pdf', 'application/pdf', 12),
        att('p2', 'report.pdf', 'application/pdf', 13),
        att('x', 'lost.txt', 'text/plain', 1),
      ],
    });
    expect(input.inlined).toEqual(['t']);
    expect(input.images).toEqual([{ id: 'i', name: 'ekran.png', mediaType: 'image/png', dataBase64: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64') }]);
    expect(input.files.map((f) => f.relativePath)).toEqual(['.hive/attachments/run-1/report.pdf', '.hive/attachments/run-1/report (2).pdf']);
    expect(await readFile(input.files[0]!.path, 'utf8')).toBe('%PDF-1.4 ...');
    expect(input.skipped).toEqual([{ id: 'x', name: 'lost.txt', reason: 'not_found' }]);
    expect(input.promptSuffix).toContain('## Attachments');
    expect(input.promptSuffix).toContain('````markdown\nline 1\n```\ncode\n```\n````');
    expect(input.promptSuffix).toContain('`.hive/attachments/run-1/report (2).pdf`');
    expect(input.promptSuffix).toContain('Images attached to the message: ekran.png');
    await rm(ws, { recursive: true, force: true });
  });

  it('saves images as files when the provider has no image input; truncates long text', async () => {
    const ws = await mkdtemp(join(tmpdir(), 'hive-ws-'));
    blobs.set('i', Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    blobs.set('long', Buffer.from('a'.repeat(TEXT_INLINE_MAX_BYTES + 10)));
    const input = await prepareRunInput(read, {
      runId: 'r2',
      workspaceDir: ws,
      supportsImages: false,
      attachments: [att('i', 'ekran.png', 'image/png', 4), att('long', 'log.txt', 'text/plain', TEXT_INLINE_MAX_BYTES + 10)],
    });
    expect(input.images).toEqual([]);
    expect(input.files.map((f) => f.name)).toEqual(['ekran.png']);
    expect((await stat(input.files[0]!.path)).size).toBe(4);
    expect(input.promptSuffix).toContain('truncated');
    await rm(ws, { recursive: true, force: true });
  });

  it('without a workspace only names the files; honours skipIds', async () => {
    blobs.set('p', Buffer.from('%PDF'));
    blobs.set('t', Buffer.from('tekst'));
    const input = await prepareRunInput(read, { runId: 'r3', attachments: [att('p', 'a.pdf', 'application/pdf', 4), att('t', 'a.txt', 'text/plain', 5)], skipIds: ['t'] });
    expect(input.skipped).toEqual([{ id: 'p', name: 'a.pdf', reason: 'no_workspace' }]);
    expect(input.inlined).toEqual([]);
  });

  it('textOnly inlines text and defers the rest', async () => {
    blobs.set('p', Buffer.from('%PDF'));
    blobs.set('t', Buffer.from('tekst'));
    const input = await prepareRunInput(read, { runId: 'r4', textOnly: true, supportsImages: true, attachments: [att('p', 'a.pdf', 'application/pdf', 4), att('t', 'a.txt', 'text/plain', 5)] });
    expect(input.inlined).toEqual(['t']);
    expect(input.deferred).toEqual([{ id: 'p', name: 'a.pdf' }]);
    expect(input.promptSuffix).toContain('Other attachments of this message: a.pdf.');
    expect(input.promptSuffix).toContain('tekst');
  });

  it('picks a fence longer than the content backticks', () => {
    expect(fenceFor('abc')).toBe('```');
    expect(fenceFor('a ```` b')).toBe('`````');
  });
});

describe('Files service', () => {
  it('signs run attachments for device runners', () => {
    const files = new Files({ services: { optional: () => undefined } } as never, { root, secret: 's', limits: filesLimitsFromEnv({}) });
    const [ra] = files.toRunAttachments([{ id: 'a1', name: 'x.pdf', mimeType: 'application/pdf', size: 3, url: '/api/chat/attachments/a1/x.pdf', sha256: 'f'.repeat(64) }]);
    expect(ra!.url.startsWith('/api/chat/attachments/a1/x.pdf?')).toBe(true);
    const q = Object.fromEntries(new URL(ra!.url, 'http://x').searchParams);
    expect(files.verifyUrl('/api/chat/attachments/a1/x.pdf', q)).toBe(true);
    expect(ra!.sha256).toBe('f'.repeat(64));
  });
});
