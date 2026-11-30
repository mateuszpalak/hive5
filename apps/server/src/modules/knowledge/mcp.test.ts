import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Project, Task } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let baseUrl: string;
let apiToken: string;
let otherToken: string;
let userId: string;
let project: Project;

const fakeTask = (projectId: string, n: number, status: string): Task => ({
  id: crypto.randomUUID(),
  orgId: project.orgId,
  boardId: 'b',
  repoId: null,
  projectId,
  number: n,
  title: `Task ${n}`,
  description: '',
  status,
  priority: 'none',
  assignee: null,
  labels: [],
  source: { kind: 'hive' },
  context: {},
  links: [],
  position: n,
  createdBy: { kind: 'system' },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  dueAt: null,
});

async function connect(token: string): Promise<Client> {
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return client;
}

function text(result: unknown): string {
  const content = (result as { content: { type: string; text: string }[] }).content;
  return content.map((c) => c.text).join('\n');
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['knowledge'] });
  t.services.provide('tasks', {
    listTasks: async (filter: { projectId?: string }) => [fakeTask(filter.projectId!, 1, 'todo'), fakeTask(filter.projectId!, 2, 'done')],
  } as never);
  const login = await t.login('ala@example.com', 'Ala');
  userId = login.user.id;
  const created = await t.app.inject({ method: 'POST', url: '/api/me/tokens', headers: t.bearer(login.token), payload: { name: 'Claude Code' } });
  apiToken = created.json().token;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(login.token), payload: { name: 'Sklep' } });
  project = p.json().project;
  const bob = await t.login('bob@example.com', 'Bob');
  otherToken = (await t.app.inject({ method: 'POST', url: '/api/me/tokens', headers: t.bearer(bob.token), payload: { name: 'x' } })).json().token;
  await t.app.listen({ port: 0, host: '127.0.0.1' });
  const addr = t.app.server.address();
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
});

afterAll(() => t?.close());

describe('MCP /mcp', () => {
  it('rejects missing or invalid tokens', async () => {
    const noAuth = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: '{}' });
    expect(noAuth.status).toBe(401);
    expect(noAuth.headers.get('www-authenticate')).toContain('Bearer');
    const bad = await fetch(`${baseUrl}/mcp`, { method: 'POST', headers: { authorization: 'Bearer hive_nope', 'content-type': 'application/json' }, body: '{}' });
    expect(bad.status).toBe(401);
    const get = await fetch(`${baseUrl}/mcp`, { headers: { authorization: `Bearer ${apiToken}` } });
    expect(get.status).toBe(405);
  });

  it('lists the hive tools', async () => {
    const client = await connect(apiToken);
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(
      [
        'canvas_append',
        'canvas_get',
        'canvas_set',
        'get_guidelines',
        'list_projects',
        'list_tasks',
        'read_code',
        'read_doc',
        'recall',
        'remember',
        'search_code',
        'search_knowledge',
        'write_doc',
      ].sort(),
    );
    await client.close();
  });

  it('writes, searches and reads docs; respects privacy between users', async () => {
    const client = await connect(apiToken);
    const created = await client.callTool({
      name: 'write_doc',
      arguments: { scope: 'project', projectId: project.id, type: 'adr', title: 'Choosing a database', body: 'We choose PostgreSQL 17.', tags: ['db'] },
    });
    expect(created.isError).toBeFalsy();
    const { id, version } = JSON.parse(text(created)) as { id: string; version: number };
    expect(version).toBe(1);

    const updated = await client.callTool({ name: 'write_doc', arguments: { id, body: 'Wybieramy PostgreSQL 17 z pgvector.', expectedVersion: 1 } });
    expect(JSON.parse(text(updated)).version).toBe(2);
    const conflict = await client.callTool({ name: 'write_doc', arguments: { id, body: 'stale', expectedVersion: 1 } });
    expect(conflict.isError).toBe(true);
    expect(text(conflict)).toContain('changed in the meantime');

    const search = await client.callTool({ name: 'search_knowledge', arguments: { query: 'pgvector' } });
    const hits = JSON.parse(text(search)) as { id: string; scope: string; url: string }[];
    expect(hits[0]).toMatchObject({ id, scope: 'project:Sklep' });
    expect(hits[0]!.url).toContain(`/knowledge/doc/${id}`);

    const read = await client.callTool({ name: 'read_doc', arguments: { id } });
    expect(text(read)).toContain('# Choosing a database');
    expect(text(read)).toContain('version: 2');
    expect(text(read)).toContain('z pgvector');

    const priv = await client.callTool({ name: 'write_doc', arguments: { scope: 'user', title: 'Private', body: 'secret password to nothing' } });
    const privId = JSON.parse(text(priv)).id as string;
    const bobClient = await connect(otherToken);
    const bobRead = await bobClient.callTool({ name: 'read_doc', arguments: { id: privId } });
    expect(bobRead.isError).toBe(true);
    expect(text(await bobClient.callTool({ name: 'search_knowledge', arguments: { query: 'secret' } }))).toBe('No results.');
    await bobClient.close();

    const missingScope = await client.callTool({ name: 'write_doc', arguments: { title: 'x' } });
    expect(missingScope.isError).toBe(true);
    await client.close();

    // REST sees the doc authored by the user (shared org brain)
    const doc = await t.services.knowledge.get(id);
    expect(doc?.author).toEqual({ kind: 'user', id: userId });
  });

  it('remember / recall', async () => {
    const client = await connect(apiToken);
    await client.callTool({ name: 'remember', arguments: { content: 'We deploy on Fridays only until 12:00', tags: ['deploy'] } });
    const recall = await client.callTool({ name: 'recall', arguments: { query: 'Fridays' } });
    expect(JSON.parse(text(recall))[0].content).toContain('Fridays');
    const memories = await t.services.knowledge.recall({ orgId: project.orgId, owner: { kind: 'user', id: userId } });
    expect(memories).toHaveLength(1);
    await client.close();
  });

  it('lists projects and tasks (via the tasks service)', async () => {
    const client = await connect(apiToken);
    const projects = JSON.parse(text(await client.callTool({ name: 'list_projects', arguments: {} }))) as { id: string; name: string }[];
    expect(projects).toEqual([expect.objectContaining({ id: project.id, name: 'Sklep' })]);
    const tasks = JSON.parse(text(await client.callTool({ name: 'list_tasks', arguments: { projectId: project.id, status: 'todo' } }))) as { number: number }[];
    expect(tasks.map((x) => x.number)).toEqual([1]);
    const unknown = await client.callTool({ name: 'list_tasks', arguments: { projectId: crypto.randomUUID() } });
    expect(unknown.isError).toBe(true);
    const guidelines = await client.callTool({ name: 'get_guidelines', arguments: { projectId: project.id } });
    expect(text(guidelines)).toBe('No guidelines.');
    await client.close();
  });
});
