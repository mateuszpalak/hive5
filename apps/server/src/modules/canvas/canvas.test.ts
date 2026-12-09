import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CanvasConflictDetails, CanvasDocument, CanvasRevision, CanvasRevisionSummary, HiveEventMap } from '@hive/contracts';
import { CANVAS_CONFLICT_CODE } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { CanvasServiceImpl } from './service.ts';
import type { CanvasPublishResult } from './types.ts';

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
let channelId: string;
let privateId: string;
const events: HiveEventMap['canvas.updated'][] = [];

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}
const canvasUrl = (id: string, rest = '') => `/api/canvas/channels/${id}${rest}`;

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'knowledge', 'canvas'] });
  const a = await t.login('ala@example.com', 'Ala');
  const b = await t.login('bob@example.com', 'Bob');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  t.bus.on('canvas.updated', (p) => void events.push(p));
  const pub = await api('POST', '/api/chat/channels', ala.token, { name: 'incident-42', kind: 'public', topic: 'Payments outage' });
  expect(pub.status).toBe(201);
  channelId = pub.body.channel.id;
  const priv = await api('POST', '/api/chat/channels', ala.token, { name: 'secret', kind: 'private' });
  privateId = priv.body.channel.id;
});

afterAll(() => t?.close());

describe('canvas REST', () => {
  it('returns an empty revision-0 document for a new channel', async () => {
    const res = await api<{ canvas: CanvasDocument; canWrite: boolean }>('GET', canvasUrl(channelId), ala.token);
    expect(res.status).toBe(200);
    expect(res.body.canvas).toMatchObject({ channelId, orgId, body: '', revision: 0, updatedBy: null, publishedDocId: null });
    expect(res.body.canWrite).toBe(true);
  });

  it('saves with expectedRevision, records revisions and emits canvas.updated', async () => {
    const first = await api<{ canvas: CanvasDocument }>('PUT', canvasUrl(channelId), ala.token, { body: '# Incident\n\nDescription', title: 'Incident 42', expectedRevision: 0 });
    expect(first.status).toBe(200);
    expect(first.body.canvas).toMatchObject({ revision: 1, title: 'Incident 42', body: '# Incident\n\nDescription\n', updatedBy: { kind: 'user', id: ala.id } });

    const second = await api<{ canvas: CanvasDocument }>('PUT', canvasUrl(channelId), ala.token, { body: '# Incident\n\nDescription\n\n## Timeline\n', expectedRevision: 1 });
    expect(second.body.canvas).toMatchObject({ revision: 2, title: 'Incident 42' });

    // same content → no new revision
    const same = await api<{ canvas: CanvasDocument }>('PUT', canvasUrl(channelId), ala.token, { body: '# Incident\n\nDescription\n\n## Timeline', expectedRevision: 2 });
    expect(same.body.canvas.revision).toBe(2);

    await new Promise((r) => setTimeout(r, 20));
    expect(events.filter((e) => e.canvas.channelId === channelId).map((e) => e.canvas.revision)).toEqual([1, 2]);

    const revs = await api<{ revisions: CanvasRevisionSummary[] }>('GET', canvasUrl(channelId, '/revisions'), bob.token);
    expect(revs.body.revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect(revs.body.revisions[1]).toMatchObject({ title: 'Incident 42', author: { kind: 'user', id: ala.id }, restoredFrom: null });
    expect(revs.body.revisions[1]!.size).toBe(Buffer.byteLength('# Incident\n\nDescription\n'));
    const one = await api<{ revision: CanvasRevision }>('GET', canvasUrl(channelId, '/revisions/1'), bob.token);
    expect(one.body.revision.body).toBe('# Incident\n\nDescription\n');
    expect((await api('GET', canvasUrl(channelId, '/revisions/99'), bob.token)).status).toBe(404);
  });

  it('rejects a stale expectedRevision with 409 canvas_conflict and the current document', async () => {
    const res = await api<{ error: { code: string; details: CanvasConflictDetails } }>('PUT', canvasUrl(channelId), bob.token, { body: 'my version', expectedRevision: 1 });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe(CANVAS_CONFLICT_CODE);
    expect(res.body.error.details.expectedRevision).toBe(1);
    expect(res.body.error.details.current).toMatchObject({ revision: 2, body: '# Incident\n\nDescription\n\n## Timeline\n' });
  });

  it('appends to a section without a revision', async () => {
    const res = await api<{ canvas: CanvasDocument }>('POST', canvasUrl(channelId, '/append'), bob.token, { text: '- 10:00 bug detected', section: 'timeline' });
    expect(res.status).toBe(200);
    expect(res.body.canvas.revision).toBe(3);
    expect(res.body.canvas.body).toBe('# Incident\n\nDescription\n\n## Timeline\n\n- 10:00 bug detected\n');
    const again = await api<{ canvas: CanvasDocument }>('POST', canvasUrl(channelId, '/append'), bob.token, { text: '- 10:05 rollback', section: 'Timeline' });
    expect(again.body.canvas.body).toBe('# Incident\n\nDescription\n\n## Timeline\n\n- 10:00 bug detected\n- 10:05 rollback\n');
  });

  it('restores an older revision as a new revision', async () => {
    const stale = await api('POST', canvasUrl(channelId, '/restore'), ala.token, { revision: 1, expectedRevision: 1 });
    expect(stale.status).toBe(409);
    const res = await api<{ canvas: CanvasDocument }>('POST', canvasUrl(channelId, '/restore'), ala.token, { revision: 1, expectedRevision: 4 });
    expect(res.status).toBe(200);
    expect(res.body.canvas).toMatchObject({ revision: 5, body: '# Incident\n\nDescription\n', title: 'Incident 42' });
    const revs = await api<{ revisions: CanvasRevisionSummary[] }>('GET', canvasUrl(channelId, '/revisions?limit=1'), ala.token);
    expect(revs.body.revisions[0]).toMatchObject({ revision: 5, restoredFrom: 1 });
    const older = await api<{ revisions: CanvasRevisionSummary[] }>('GET', canvasUrl(channelId, '/revisions?before=3'), ala.token);
    expect(older.body.revisions.map((r) => r.revision)).toEqual([2, 1]);
    expect((await api('POST', canvasUrl(channelId, '/restore'), ala.token, { revision: 42, expectedRevision: 5 })).status).toBe(404);
  });

  it('follows channel access: private channels are hidden, archived are read-only', async () => {
    expect((await api('GET', canvasUrl(privateId), bob.token)).status).toBe(404);
    expect((await api('PUT', canvasUrl(privateId), bob.token, { body: 'x', expectedRevision: 0 })).status).toBe(404);
    expect((await api('PUT', canvasUrl(privateId), ala.token, { body: 'sekret', expectedRevision: 0 })).status).toBe(200);

    const arch = await api('POST', '/api/chat/channels', ala.token, { name: 'stary', kind: 'public' });
    const archId = arch.body.channel.id as string;
    // archived directly: the archive flow itself belongs to the chat module
    await t.db`UPDATE chat_channels SET archived_at = now() WHERE id = ${archId}`;
    const read = await api<{ canWrite: boolean }>('GET', canvasUrl(archId), ala.token);
    expect(read.status).toBe(200);
    expect(read.body.canWrite).toBe(false);
    expect((await api('PUT', canvasUrl(archId), ala.token, { body: 'x', expectedRevision: 0 })).status).toBe(403);
  });

  it('refuses DMs and unknown channels', async () => {
    const dm = await api('POST', '/api/chat/dms', ala.token, { members: [{ kind: 'user', id: bob.id }] });
    const dmId = (dm.body.channel?.id ?? dm.body.channelId) as string;
    expect((await api('GET', canvasUrl(dmId), ala.token)).status).toBe(400);
    expect((await api('GET', canvasUrl('00000000-0000-4000-8000-000000000000'), ala.token)).status).toBe(404);
  });

  it('rejects documents over the size limit', async () => {
    const res = await api('PUT', canvasUrl(privateId), ala.token, { body: 'ż'.repeat(140_000), expectedRevision: 1 });
    expect(res.status).toBe(413);
  });

  it('publishes to knowledge and updates the same doc on the next publish', async () => {
    const first = await api<CanvasPublishResult>('POST', canvasUrl(channelId, '/publish'), bob.token, {});
    expect(first.status).toBe(200);
    expect(first.body.doc).toMatchObject({ title: 'Incident 42', scope: 'org', version: 1, created: true });
    expect(first.body.canvas.publishedDocId).toBe(first.body.doc.id);
    expect(first.body.canvas.publishedAt).toBeTruthy();
    const doc = await t.services.knowledge.get(first.body.doc.id);
    expect(doc).toMatchObject({ body: '# Incident\n\nDescription\n', tags: expect.arrayContaining(['canvas', 'channel-incident-42']) });

    await api('POST', canvasUrl(channelId, '/append'), ala.token, { text: '## Lessons\n\nMore tests.' });
    const second = await api<CanvasPublishResult>('POST', canvasUrl(channelId, '/publish'), ala.token, { title: 'Post mortem: incident 42' });
    expect(second.body.doc).toMatchObject({ id: first.body.doc.id, version: 2, created: false, title: 'Post mortem: incident 42' });
    expect((await t.services.knowledge.get(first.body.doc.id))?.body).toContain('More tests.');

    const empty = await api('POST', '/api/chat/channels', ala.token, { name: 'empty', kind: 'public' });
    expect((await api('POST', canvasUrl(empty.body.channel.id, '/publish'), ala.token, {})).status).toBe(400);
    expect((await api('POST', canvasUrl(empty.body.channel.id, '/publish'), ala.token, { scope: 'project' })).status).toBe(400);
  });

  it('only the owner of a private channel (or an admin) publishes its document org-wide', async () => {
    const priv = await api('POST', '/api/chat/channels', ala.token, { name: 'board', kind: 'private' });
    const id = priv.body.channel.id as string;
    expect((await api('POST', `/api/chat/channels/${id}/members`, ala.token, { members: [{ kind: 'user', id: bob.id }] })).status).toBe(200);
    expect((await api('PUT', canvasUrl(id), bob.token, { body: '# Board plan', expectedRevision: 0 })).status).toBe(200);
    const denied = await api<{ error: { message: string } }>('POST', canvasUrl(id, '/publish'), bob.token, {});
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toContain('channel owner');
    expect((await api('POST', canvasUrl(id, '/publish'), ala.token, {})).status).toBe(200);
  });

  it('follows the module switch, not the preview flag (PLQ-640, D86)', async () => {
    // the org-level preview flag no longer gates the server
    expect((await api('PUT', `/api/orgs/${orgId}/features/channel-canvas`, ala.token, { enabled: false })).status).toBe(200);
    expect((await api('GET', canvasUrl(channelId), ala.token)).status).toBe(200);
    await api('PUT', `/api/orgs/${orgId}/features/channel-canvas`, ala.token, { enabled: null });

    const before = await api<{ canvas: CanvasDocument }>('GET', canvasUrl(channelId), ala.token);
    expect((await api('PUT', `/api/orgs/${orgId}/modules/canvas`, ala.token, { enabled: false })).status).toBe(200);
    for (const [method, url, payload] of [
      ['GET', canvasUrl(channelId), undefined],
      ['PUT', canvasUrl(channelId), { body: 'x', expectedRevision: before.body.canvas.revision }],
      ['POST', canvasUrl(channelId, '/append'), { text: 'x' }],
      ['POST', canvasUrl(channelId, '/publish'), {}],
    ] as const) {
      const res = await api<{ error: { code: string } }>(method, url, bob.token, payload);
      expect(res.status, `${method} ${url}`).toBe(404);
      expect(res.body.error.code).toBe('module_off');
    }
    const AGENT = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const def = (t.services.canvas as CanvasServiceImpl).agentTools({ orgId, agentId: AGENT, actingUserId: ala.id, channelId }).find((d) => d.name === 'canvas_get')!;
    const refused = await def.handler(def.inputSchema.parse({}), { orgId, actingUserId: ala.id });
    expect(refused).toMatchObject({ isError: true });
    expect(String(refused.content)).toContain('turned off');

    // on again: the document is still there
    expect((await api('PUT', `/api/orgs/${orgId}/modules/canvas`, ala.token, { enabled: true })).status).toBe(200);
    const after = await api<{ canvas: CanvasDocument }>('GET', canvasUrl(channelId), ala.token);
    expect(after.status).toBe(200);
    expect(after.body.canvas).toMatchObject({ revision: before.body.canvas.revision, body: before.body.canvas.body });
    expect((await def.handler(def.inputSchema.parse({}), { orgId, actingUserId: ala.id })).isError).toBeFalsy();
  });

  it('refuses publishing while the knowledge module is off (PLQ-640)', async () => {
    expect((await api('PUT', `/api/orgs/${orgId}/modules/knowledge`, ala.token, { enabled: false })).status).toBe(200);
    try {
      const res = await api<{ error: { code: string; details: { module: string } } }>('POST', canvasUrl(channelId, '/publish'), ala.token, {});
      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ code: 'module_off', details: { module: 'knowledge' } });
    } finally {
      await api('PUT', `/api/orgs/${orgId}/modules/knowledge`, ala.token, { enabled: true });
    }
    expect((await api('POST', canvasUrl(channelId, '/publish'), ala.token, {})).status).toBe(200);
  });
});

describe('canvas agent tools', () => {
  const AGENT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const tools = (actingUserId: string, channel: string | null = channelId) =>
    Object.fromEntries((t.services.canvas as CanvasServiceImpl).agentTools({ orgId, agentId: AGENT, actingUserId, channelId: channel }).map((d) => [d.name, d]));
  const call = async (actingUserId: string, name: string, input: Record<string, unknown>, channel: string | null = channelId) => {
    const def = tools(actingUserId, channel)[name]!;
    return def.handler(def.inputSchema.parse(input), { orgId, actingUserId });
  };

  it('exposes canvas_get, canvas_set and canvas_append', () => {
    expect(Object.keys(tools(ala.id))).toEqual(['canvas_get', 'canvas_set', 'canvas_append']);
    expect(tools(ala.id)['canvas_get']!.readOnly).toBe(true);
  });

  it('reads and writes as the agent with optimistic concurrency', async () => {
    const got = await call(bob.id, 'canvas_get', {});
    expect(got.isError).toBeFalsy();
    const doc = got.content as { revision: number; body: string };
    const set = await call(bob.id, 'canvas_set', { body: `${doc.body}\n## Actions\n\n- [ ] tests`, expectedRevision: doc.revision });
    expect(set.isError).toBeFalsy();
    expect(set.content).toMatchObject({ saved: true, revision: doc.revision + 1, updatedBy: { kind: 'agent', id: AGENT } });

    const stale = await call(bob.id, 'canvas_set', { body: 'overwrite', expectedRevision: doc.revision });
    expect(stale.isError).toBe(true);
    expect(stale.content).toMatchObject({ error: 'canvas_conflict', current: { revision: doc.revision + 1 } });

    const app = await call(bob.id, 'canvas_append', { text: '- [ ] monitoring', section: 'Actions' });
    expect(app.isError).toBeFalsy();
    const after = await t.services.canvas.get(channelId);
    expect(after.body).toContain('- [ ] tests\n- [ ] monitoring\n');
    expect(after.updatedBy).toEqual({ kind: 'agent', id: AGENT });
  });

  it('uses the acting user access and needs a channel', async () => {
    const denied = await call(bob.id, 'canvas_get', {}, privateId);
    expect(denied.isError).toBe(true);
    const allowed = await call(ala.id, 'canvas_get', {}, privateId);
    expect(allowed.isError).toBeFalsy();
    const none = await call(ala.id, 'canvas_get', {}, null);
    expect(none).toMatchObject({ isError: true });
    const explicit = await call(ala.id, 'canvas_get', { channelId: privateId }, null);
    expect(explicit.isError).toBeFalsy();
  });

  it('runs without the owner authority reach only their own channel and public ones (p.3b)', async () => {
    const restricted = (channel: string | null) =>
      Object.fromEntries(
        (t.services.canvas as CanvasServiceImpl).agentTools({ orgId, agentId: AGENT, actingUserId: ala.id, channelId: channel, onlyRunChannelOrPublic: true }).map((d) => [d.name, d]),
      );
    const run = (channel: string | null, input: Record<string, unknown>) => {
      const def = restricted(channel)['canvas_get']!;
      return def.handler(def.inputSchema.parse(input), { orgId, actingUserId: ala.id });
    };
    // another (private) channel the acting user could read → refused
    const other = await run(channelId, { channelId: privateId });
    expect(other).toMatchObject({ isError: true });
    expect(String(other.content)).toContain('only to the document of its own conversation');
    // the run's own channel, even private → fine; public channels → fine
    expect((await run(privateId, {})).isError).toBeFalsy();
    expect((await run(privateId, { channelId })).isError).toBeFalsy();
  });
});
