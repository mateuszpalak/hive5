import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Task, WorkflowRun } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef } from './types.ts';

let t: TestApp;
let token: string;
let orgId: string;
let projectId: string;
const secret = 'sentry-hook-secret';

async function api<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function automation(slug = 'sentry-bugfix'): Promise<AutomationDef> {
  const list = await api<{ automations: AutomationDef[] }>('GET', '/api/automations');
  const found = list.body.automations.find((a) => a.catalogSlug === slug);
  if (!found) throw new Error('catalog automation not created');
  return found;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents', 'apps', 'automations', 'chat', 'knowledge', 'marketplace', 'tasks', 'workflows'] });
  const owner = await t.login('wlasciciel@example.com', 'Ola');
  token = owner.token;
  orgId = (await t.identity.listOrgs(owner.user.id))[0]!.id;
  const project = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(token), 'x-hive-org': orgId }, payload: { name: 'Backend' } });
  projectId = project.json<{ project: { id: string } }>().project.id;
});

afterAll(() => t?.close());

describe('marketplace automation settings', () => {
  it('install → configure → webhook → task + workflow run', async () => {
    const installed = await api('POST', '/api/marketplace/installations', { kind: 'automation', slug: 'sentry-bugfix' });
    expect(installed.status, JSON.stringify(installed.body)).toBe(201);
    await t.bus.idle();

    const before = await automation();
    expect(before.enabled).toBe(false);
    expect(before.configMissing).toEqual(['Project where the tasks are created']);

    const fields = await api<{ fields: { key: string; type: string; required: boolean }[] }>('GET', '/api/marketplace/installations/automation/sentry-bugfix/settings');
    expect(fields.status).toBe(200);
    expect(fields.body.fields).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'projectId', type: 'project', required: true }), expect.objectContaining({ key: 'assigneeAgent', type: 'string' })]),
    );

    const wrong = await api('PATCH', '/api/marketplace/installations/automation/sentry-bugfix', { settings: { projectId: '00000000-0000-4000-8000-000000000000' } });
    expect(wrong.status).toBe(400);
    const saved = await api('PATCH', '/api/marketplace/installations/automation/sentry-bugfix', { settings: { projectId } });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    await t.bus.idle();

    const after = await automation();
    expect(after.enabled).toBe(true);
    expect(after.configMissing).toEqual([]);
    expect(after.actions[0]).toMatchObject({ kind: 'create_task', projectId });

    const integ = await api('PUT', '/api/automations/integrations/sentry', { enabled: true, settings: { authToken: 'sntrys_x', org: 'acme', webhookSecret: secret } });
    expect(integ.status, JSON.stringify(integ.body)).toBe(200);
    const issue = { id: '9001', shortId: 'BACKEND-1', title: 'TypeError in getUser', level: 'error', web_url: 'https://acme.sentry.io/issues/9001/', count: '3', project: { slug: 'backend' } };
    const raw = JSON.stringify({ action: 'created', data: { issue } });
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/plugins/sentry/webhook?org=${orgId}`,
      headers: { 'content-type': 'application/json', 'sentry-hook-resource': 'issue', 'sentry-hook-signature': createHmac('sha256', secret).update(raw).digest('hex') },
      payload: raw,
    });
    expect(res.statusCode).toBe(202);
    expect(res.json<{ runIds: string[] }>().runIds).toHaveLength(1);
    await automationsInternals(t.services.automations)!.engine.idle();
    await t.bus.idle();

    const tasks = await api<{ tasks: Task[] }>('GET', `/api/tasks/projects/${projectId}/tasks`);
    const task = (tasks.body.tasks ?? []).find((x) => x.title.includes('TypeError in getUser'));
    expect(task, JSON.stringify(tasks.body)).toBeTruthy();
    const runs = await api<{ runs: WorkflowRun[] }>('GET', `/api/workflows/runs?taskId=${task!.id}`);
    expect(runs.body.runs.length).toBeGreaterThanOrEqual(1);
  });

  it('clears what is missing when it is filled in on the automation itself, and only then (PLQ-953)', async () => {
    const installed = await api('POST', '/api/marketplace/installations', { kind: 'automation', slug: 'daily-digest' });
    expect(installed.status, JSON.stringify(installed.body)).toBe(201);
    await t.bus.idle();
    const { id, actions, configMissing } = await automation('daily-digest');
    expect(configMissing).toEqual(['Team channel']);

    const renamed = await api<{ automation: AutomationDef }>('PATCH', `/api/automations/${id}`, { name: 'Morning digest' });
    expect(renamed.body.automation).toMatchObject({ name: 'Morning digest', configMissing: ['Team channel'] });

    const saved = await api<{ automation: AutomationDef }>('PATCH', `/api/automations/${id}`, { actions: actions.map((a) => ({ ...a, replyToOwnerDm: true })), enabled: true });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.automation).toMatchObject({ enabled: true, configMissing: [] });
    expect((await automation('daily-digest')).configMissing).toEqual([]);
  });
});
