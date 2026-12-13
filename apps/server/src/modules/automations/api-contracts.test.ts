import { randomUUID } from 'node:crypto';
import { afterAll, vi, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  automationDetailResponseSchema,
  automationIntegrationPollSchema,
  automationIntegrationResponseSchema,
  automationIntegrationsResponseSchema,
  automationIntegrationTestSchema,
  automationOptionsSchema,
  automationPollOutcomeSchema,
  projectReposResponseSchema,
  automationResponseSchema,
  automationRunsResponseSchema,
  automationRunStartedSchema,
  automationSchedulePreviewSchema,
  automationsResponseSchema,
  type ChatService,
  type Message,
  type PostMessageInput,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';

let t: TestApp;
let token: string;
let orgId: string;
let projectId: string;
const channelId = randomUUID();

const chat = {
  async postMessage(input: PostMessageInput): Promise<Message> {
    return {
      id: randomUUID(),
      channelId: input.channelId,
      threadId: null,
      author: input.author,
      body: input.body,
      mentions: [],
      reactions: [],
      attachments: [],
      replyCount: 0,
      metadata: {},
      editedAt: null,
      deletedAt: null,
      createdAt: new Date().toISOString(),
    };
  },
  async getChannel(id: string) {
    return id === channelId ? { id, orgId, kind: 'public' } : null;
  },
  async canRead() {
    return true;
  },
  async canWrite() {
    return true;
  },
};

async function call(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract(schema: z.ZodType, body: unknown): void {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations'], env: { HIVE_AUTOMATIONS_BACKGROUND: '0' } });
  const login = await t.login('ala@contracts.test', 'Ala');
  token = login.token;
  orgId = (await t.identity.listOrgs(login.user.id))[0]!.id;
  t.services.provide('chat', chat as unknown as ChatService);
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(token), 'x-hive-org': orgId }, payload: { name: 'Contracts' } });
  projectId = p.json().project.id;
  vi.stubGlobal('fetch', async () => new Response('[]', { status: 200, headers: { 'content-type': 'application/json' } }));
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await t?.close();
});

describe('automations responses match the web contracts (PLQ-643 plan row 3.6)', () => {
  it('automations, runs, options and schedule preview', async () => {
    const created = await call('POST', '/api/automations', {
      name: 'Daily note',
      projectId,
      trigger: { kind: 'schedule', cron: '0 9 * * *', timezone: 'Europe/Warsaw', preset: { type: 'daily', time: '09:00' } },
      actions: [{ kind: 'post_message', channelId, body: 'Good morning' }],
    });
    expectContract(automationResponseSchema, created);
    const id = automationResponseSchema.parse(created).automation.id;
    expectContract(automationResponseSchema, await call('PATCH', `/api/automations/${id}`, { description: 'Edited' }));
    expectContract(automationsResponseSchema, await call('GET', '/api/automations'));
    expectContract(automationDetailResponseSchema, await call('GET', `/api/automations/${id}`));
    expectContract(automationRunStartedSchema, await call('POST', `/api/automations/${id}/run`, {}));
    await automationsInternals(t.services.automations)!.engine.idle();
    const runs = await call('GET', `/api/automations/${id}/runs?limit=50`);
    expectContract(automationRunsResponseSchema, runs);
    expect(automationRunsResponseSchema.parse(runs).runs.length).toBeGreaterThan(0);
    expectContract(automationOptionsSchema, await call('GET', '/api/automations/options'));
    expectContract(automationSchedulePreviewSchema, await call('POST', '/api/automations/schedule-preview', { preset: { type: 'daily', time: '09:00' } }));
    expectContract(automationSchedulePreviewSchema, await call('POST', '/api/automations/schedule-preview', { preset: { type: 'cron' }, cron: 'nope' }));
    expectContract(projectReposResponseSchema, await call('GET', '/api/repos'));
  });

  it('an automation that names its agent and workflow by slug, as catalog automations do (PLQ-690)', async () => {
    const created = await call('POST', '/api/automations', {
      name: 'By slug',
      trigger: { kind: 'schedule', cron: '0 9 * * *', timezone: 'Europe/Warsaw' },
      actions: [
        { kind: 'run_agent', agentId: '', agentSlug: 'team-digest', instruction: 'Digest' },
        { kind: 'run_workflow', workflowId: '', workflowSlug: 'bugfix-sentry' },
      ],
    });
    expectContract(automationResponseSchema, created);
    const id = automationResponseSchema.parse(created).automation.id;
    expectContract(automationDetailResponseSchema, await call('GET', `/api/automations/${id}`));
    expectContract(automationsResponseSchema, await call('GET', '/api/automations'));
  });

  it('integrations, polling and poll triggers', async () => {
    expectContract(automationIntegrationsResponseSchema, await call('GET', '/api/automations/integrations'));
    const saved = await call('PUT', '/api/automations/integrations/github', { enabled: true, settings: { token: 'ghp_test', webhookSecret: 'whsec', repos: [{ projectId, repo: 'acme/web' }] } });
    expectContract(automationIntegrationResponseSchema, saved);
    expectContract(automationIntegrationTestSchema, await call('POST', '/api/automations/integrations/github/test', {}));
    expectContract(automationIntegrationResponseSchema, await call('PUT', '/api/automations/integrations/github/polling', { enabled: true, intervalSeconds: 120 }));
    expectContract(automationIntegrationPollSchema, await call('POST', '/api/automations/integrations/github/poll', {}));
    expectContract(automationIntegrationsResponseSchema, await call('GET', '/api/automations/integrations'));
    const poller = await call('POST', '/api/automations', {
      name: 'Poll PRs',
      trigger: { kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 600 },
      actions: [{ kind: 'post_message', channelId, body: 'PR #{{pr.number}}' }],
    });
    const id = automationResponseSchema.parse(poller).automation.id;
    const detail = await call('GET', `/api/automations/${id}`);
    expectContract(automationDetailResponseSchema, detail);
    expect(automationDetailResponseSchema.parse(detail).poll).not.toBeNull();
    expectContract(automationPollOutcomeSchema, await call('POST', `/api/automations/${id}/poll`, {}));
  });
});
