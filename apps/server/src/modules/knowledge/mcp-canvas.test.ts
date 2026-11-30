import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

/** PLAN §15.1 p.11 — canvas_get / canvas_set / canvas_append on the external MCP server. */

let t: TestApp;
let baseUrl: string;
let alaToken: string;
let bobToken: string;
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
});
