import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

/** PLQ-640 (D86): the knowledge module switched off in an org keeps its data and refuses its actions. */

let t: TestApp;
let ala: { token: string; id: string };
let orgId: string;

async function api<T = any>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(ala.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'knowledge'] });
  const a = await t.login('ala@example.com', 'Ala');
  ala = { token: a.token, id: a.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
});

afterAll(() => t?.close());

describe('knowledge module off', () => {
  it('refuses "Save to knowledge" in chat and the knowledge routes, keeps the documents and works again when on', async () => {
    const channel = (await api('POST', '/api/chat/channels', { name: 'decisions', kind: 'public' })).body.channel.id as string;
    const post = async (body: string) => (await api('POST', `/api/chat/channels/${channel}/messages`, { body })).body.message.id as string;
    const saved = await api<{ doc: { id: string } }>('POST', `/api/chat/messages/${await post('We pick Postgres')}/knowledge`, { scope: 'org' });
    expect(saved.status).toBe(201);

    expect((await api('PUT', `/api/orgs/${orgId}/modules/knowledge`, { enabled: false })).status).toBe(200);
    try {
      const refused = await api<{ error: { code: string; details: { module: string } } }>('POST', `/api/chat/messages/${await post('And Redis for queues')}/knowledge`, { scope: 'org' });
      expect(refused.status).toBe(404);
      expect(refused.body.error).toMatchObject({ code: 'module_off', details: { module: 'knowledge' } });
      expect((await api('GET', `/api/knowledge/docs/${saved.body.doc.id}`)).status).toBe(404);
      // the document is kept
      expect((await t.db`SELECT 1 FROM knowledge_docs WHERE id = ${saved.body.doc.id}`).length).toBe(1);
    } finally {
      await api('PUT', `/api/orgs/${orgId}/modules/knowledge`, { enabled: true });
    }
    expect((await api('GET', `/api/knowledge/docs/${saved.body.doc.id}`)).status).toBe(200);
    expect((await api('POST', `/api/chat/messages/${await post('Back on')}/knowledge`, { scope: 'org' })).status).toBe(201);
  });
});
