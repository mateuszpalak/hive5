import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  apiTokenCreatedSchema,
  apiTokensResponseSchema,
  codeIndexOverviewSchema,
  codeSearchResultSchema,
  knowledgeDisabledGuidelinesResponseSchema,
  knowledgeDocDetailSchema,
  knowledgeDocResponseSchema,
  knowledgeDocsResponseSchema,
  knowledgeMcpInfoSchema,
  knowledgeMemoriesResponseSchema,
  knowledgeMemoryResponseSchema,
  knowledgeRulesOverviewSchema,
  knowledgeSearchResponseSchema,
  knowledgeSemanticInfoSchema,
  knowledgeTagsResponseSchema,
  knowledgeTreeResponseSchema,
  knowledgeVersionsResponseSchema,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let token: string;
let projectId: string;

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract(schema: z.ZodType, body: unknown): void {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['knowledge'] });
  token = (await t.login('ala@contracts.test', 'Ala')).token;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(token), payload: { name: 'Contracts' } });
  projectId = p.json().project.id;
});

afterAll(async () => {
  await t?.close();
});

describe('knowledge responses match the web contracts (PLQ-643 plan row 3.6)', () => {
  it('docs, versions, search, tree and tags', async () => {
    const created = await call('POST', '/api/knowledge/docs', { scope: { kind: 'project', projectId }, type: 'note', title: 'Kontrakt', body: 'Body text for search', tags: ['api'], links: [] });
    expectContract(knowledgeDocResponseSchema, created);
    const id = knowledgeDocResponseSchema.parse(created).doc.id;
    expectContract(knowledgeDocResponseSchema, await call('PATCH', `/api/knowledge/docs/${id}`, { body: 'Body text for search, edited' }));
    expectContract(knowledgeDocsResponseSchema, await call('GET', '/api/knowledge/docs'));
    expectContract(knowledgeDocDetailSchema, await call('GET', `/api/knowledge/docs/${id}`));
    expectContract(knowledgeVersionsResponseSchema, await call('GET', `/api/knowledge/docs/${id}/versions`));
    expectContract(knowledgeDocResponseSchema, await call('POST', `/api/knowledge/docs/${id}/versions/1/restore`, {}));
    const search = await call('GET', '/api/knowledge/search?q=search');
    expectContract(knowledgeSearchResponseSchema, search);
    expect(knowledgeSearchResponseSchema.parse(search).hits.length).toBeGreaterThan(0);
    expectContract(knowledgeTreeResponseSchema, await call('GET', '/api/knowledge/tree'));
    expectContract(knowledgeTagsResponseSchema, await call('GET', '/api/knowledge/tags'));
  });

  it('memories', async () => {
    const created = await call('POST', '/api/knowledge/memories', { content: 'Prefers short answers', tags: ['style'] });
    expectContract(knowledgeMemoryResponseSchema, created);
    const id = knowledgeMemoryResponseSchema.parse(created).memory.id;
    expectContract(knowledgeMemoryResponseSchema, await call('PATCH', `/api/knowledge/memories/${id}`, { content: 'Prefers very short answers', tags: [] }));
    expectContract(knowledgeMemoriesResponseSchema, await call('GET', '/api/knowledge/memories'));
  });

  it('rules, semantic search, code index and MCP', async () => {
    expectContract(knowledgeRulesOverviewSchema, await call('GET', `/api/knowledge/projects/${projectId}/rules`));
    expectContract(knowledgeDisabledGuidelinesResponseSchema, await call('PUT', `/api/knowledge/projects/${projectId}/rules/disabled`, { ids: [] }));
    expectContract(knowledgeSemanticInfoSchema, await call('GET', '/api/knowledge/semantic'));
    expectContract(codeIndexOverviewSchema, await call('GET', '/api/knowledge/code'));
    expectContract(codeSearchResultSchema, await call('GET', '/api/knowledge/code/search?q=main'));
    expectContract(knowledgeMcpInfoSchema, await call('GET', '/api/knowledge/mcp-info'));
  });

  it('API tokens', async () => {
    expectContract(apiTokenCreatedSchema, await call('POST', '/api/me/tokens', { name: 'mcp' }));
    expectContract(apiTokensResponseSchema, await call('GET', '/api/me/tokens'));
  });
});
