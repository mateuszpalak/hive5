import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

/** PLAN §15.1 p.11: canvas_get / canvas_set / canvas_append on the external MCP server. */

let t: TestApp;
let baseUrl: string;
let alaToken: string;
let bobToken: string;
let alaSession: string;
let orgId: string;
let publicId: string;
let privateId: string;

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

const text = (result: unknown): string => (result as { content: { text: string }[] }).content.map((c) => c.text).join('\n');
const isError = (result: unknown): boolean => Boolean((result as { isError?: boolean }).isError);

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'knowledge', 'canvas'] });
  const ala = await t.login('ala@example.com', 'Ala');
  const bob = await t.login('bob@example.com', 'Bob');
  const token = async (session: string) => (await t.app.inject({ method: 'POST', url: '/api/me/tokens', headers: t.bearer(session), payload: { name: 'MCP' } })).json().token as string;
  alaToken = await token(ala.token);
  alaSession = ala.token;
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  bobToken = await token(bob.token);
  const channel = async (name: string, kind: 'public' | 'private') =>
    (await t.app.inject({ method: 'POST', url: '/api/chat/channels', headers: t.bearer(ala.token), payload: { name, kind } })).json().channel.id as string;
  publicId = await channel('incydent', 'public');
  privateId = await channel('tajny', 'private');
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = t.app.server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => t?.close());

describe('MCP canvas tools', () => {
  it('reads, writes with expectedRevision (conflicts reported) and appends as the token user', async () => {
    const client = await connect(alaToken);
    const first = JSON.parse(text(await client.callTool({ name: 'canvas_get', arguments: { channelId: publicId } }))) as { revision: number };
    expect(first.revision).toBe(0);
    const saved = await client.callTool({ name: 'canvas_set', arguments: { channelId: publicId, body: '# Timeline\n\n- 10:00 alert', expectedRevision: 0 } });
    expect(isError(saved)).toBe(false);
    expect(JSON.parse(text(saved))).toEqual({ saved: true, revision: 1 });
    const stale = await client.callTool({ name: 'canvas_set', arguments: { channelId: publicId, body: 'nadpisz', expectedRevision: 0 } });
    expect(text(stale)).toContain('Conflict: the document already has version 1');
    expect(text(stale)).toContain('10:00 alert');
    const appended = await client.callTool({ name: 'canvas_append', arguments: { channelId: publicId, text: '- 10:05 rollback', section: 'Timeline' } });
    expect(JSON.parse(text(appended))).toEqual({ saved: true, revision: 2 });
    const doc = await t.services.canvas.get(publicId);
    expect(doc.body).toContain('- 10:05 rollback');
    expect(doc.updatedBy).toMatchObject({ kind: 'user' });
    await client.close();
  });

  it('follows channel access: a private channel of others is not found', async () => {
    const client = await connect(bobToken);
    const res = await client.callTool({ name: 'canvas_get', arguments: { channelId: privateId } });
    expect(isError(res)).toBe(true);
    expect(text(res)).toContain('The channel does not exist');
    await client.close();
  });

  it('hides and refuses the tools of a module that is off in the org, and restores them (PLQ-640, D86)', async () => {
    const toggle = async (id: string, enabled: boolean) =>
      expect((await t.app.inject({ method: 'PUT', url: `/api/orgs/${orgId}/modules/${id}`, headers: t.bearer(alaSession), payload: { enabled } })).statusCode).toBe(200);
    const names = async (client: Client) => (await client.listTools()).tools.map((x) => x.name);
    const stale = await connect(alaToken);
    expect(await names(stale)).toEqual(expect.arrayContaining(['canvas_get', 'search_knowledge', 'write_doc', 'search_code', 'remember']));

    await toggle('knowledge', false);
    await toggle('canvas', false);
    try {
      const fresh = await connect(alaToken);
      const listed = await names(fresh);
      for (const gone of ['canvas_get', 'canvas_set', 'canvas_append', 'search_knowledge', 'read_doc', 'search_code', 'read_code', 'write_doc']) expect(listed).not.toContain(gone);
      // memory, guidelines, projects and tasks are not the knowledge base: they stay
      expect(listed).toEqual(expect.arrayContaining(['remember', 'recall', 'get_guidelines', 'list_projects']));
      await fresh.close();
      // a client that listed the tools before the switch is refused when it calls them (the
      // server is stateless: the tool is no longer there)
      for (const [name, args] of [
        ['canvas_get', { channelId: publicId }],
        ['search_knowledge', { query: 'x' }],
      ] as const) {
        const res = await stale.callTool({ name, arguments: args });
        expect(isError(res), name).toBe(true);
        expect(text(res)).toContain(`Tool ${name} not found`);
      }
    } finally {
      await toggle('knowledge', true);
      await toggle('canvas', true);
    }
    expect(isError(await stale.callTool({ name: 'canvas_get', arguments: { channelId: publicId } }))).toBe(false);
    expect(isError(await stale.callTool({ name: 'search_knowledge', arguments: { query: 'x' } }))).toBe(false);
    await stale.close();
  });
});
