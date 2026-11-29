import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Task, WorkflowRun } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { automationsInternals } from './index.ts';
import type { AutomationDef } from './types.ts';

/**
 * End to end with the real catalog: install the "Nowy błąd w Sentry → zadanie + bugfix" starter
 * automation, fill in its settings in the marketplace, send a signed Sentry webhook and get a task
 * plus a bugfix workflow run.
 */

let t: TestApp;
let token: string;
let orgId: string;
let projectId: string;
const secret = 'sentry-hook-secret';

async function api<T = unknown>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(token), 'x-hive-org': orgId }, ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function automation(): Promise<AutomationDef> {
  const list = await api<{ automations: AutomationDef[] }>('GET', '/api/automations');
  const found = list.body.automations.find((a) => a.catalogSlug === 'sentry-bugfix');
  if (!found) throw new Error('catalog automation not created');
  return found;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['agents', 'automations', 'chat', 'knowledge', 'marketplace', 'tasks', 'workflows'] });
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

    // created disabled, flagged as needing configuration
    const before = await automation();
    expect(before.enabled).toBe(false);
    expect(before.configMissing).toEqual(['Projekt, w którym powstają zadania']);

    // settings come from automation.json (project picker + agent slug)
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

    // the Sentry integration (webhook secret) and a signed webhook
    const integ = await api('PUT', '/api/automations/integrations/sentry', { enabled: true, settings: { authToken: 'sntrys_x', org: 'acme', webhookSecret: secret } });
    expect(integ.status, JSON.stringify(integ.body)).toBe(200);
    const issue = { id: '9001', shortId: 'BACKEND-1', title: 'TypeError w getUser', level: 'error', web_url: 'https://acme.sentry.io/issues/9001/', count: '3', project: { slug: 'backend' } };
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
    const task = (tasks.body.tasks ?? []).find((x) => x.title.includes('TypeError w getUser'));
    expect(task, JSON.stringify(tasks.body)).toBeTruthy();
    const runs = await api<{ runs: WorkflowRun[] }>('GET', `/api/workflows/runs?taskId=${task!.id}`);
    expect(runs.body.runs.length).toBeGreaterThanOrEqual(1);
  });
});
