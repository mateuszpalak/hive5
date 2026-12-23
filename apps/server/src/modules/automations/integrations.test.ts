import { createHmac } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Json, JsonObject, MarketplaceService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { AutomationDef, IntegrationSummary } from './types.ts';

function fakeMarketplace() {
  const installs = new Map<string, { enabled: boolean; version: string; settings: JsonObject }>();
  const calls = { install: 0, patches: [] as Record<string, Json | undefined>[] };
  const key = (orgId: string, slug: string) => `${orgId}:${slug}`;
  const service = {
    async getInstalledItem({ orgId, slug }: { orgId: string; slug: string }) {
      const i = installs.get(key(orgId, slug));
      return i ? { installation: { enabled: i.enabled, version: i.version, settings: {} }, manifest: {}, dir: '' } : null;
    },
    async install({ orgId, slug }: { orgId: string; slug: string }) {
      calls.install++;
      installs.set(key(orgId, slug), { enabled: true, version: '0.1.0', settings: {} });
      return {};
    },
    async getAppSettings({ orgId, slug }: { orgId: string; slug: string }) {
      return installs.get(key(orgId, slug))?.settings ?? null;
    },
    async updateSettings({ orgId, slug, patch }: { orgId: string; slug: string; patch: Record<string, Json | undefined> }) {
      calls.patches.push(patch);
      const i = installs.get(key(orgId, slug))!;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) continue;
        if (v === null || v === '') delete i.settings[k];
        else i.settings[k] = v;
      }
      return {};
    },
    async setEnabled({ orgId, slug, enabled }: { orgId: string; slug: string; enabled: boolean }) {
      installs.get(key(orgId, slug))!.enabled = enabled;
      return {};
    },
    async list() {
      return [];
    },
    async uninstall() {},
    async getInstalled({ orgId }: { orgId: string }) {
      return [...installs.entries()].filter(([k]) => k.startsWith(`${orgId}:`)).map(([k, i]) => ({ kind: 'app', slug: k.slice(orgId.length + 1), version: i.version, enabled: i.enabled }));
    },
  };
  return { service, installs, calls };
}

let t: TestApp;
let token: string;
let orgId: string;
let projectId: string;
const mp = fakeMarketplace();
const createdTasks: string[] = [];

beforeAll(async () => {
  t = await createTestApp({ modules: ['apps', 'automations', 'integrations-github', 'integrations-sentry'] });
  t.services.provide('marketplace', mp.service as unknown as MarketplaceService);
  const login = await t.login('admin@example.com', 'Ada');
  token = login.token;
  orgId = (await t.identity.listOrgs(login.user.id))[0]!.id;
  const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: { ...t.bearer(token), 'x-hive-org': orgId }, payload: { name: 'Web' } });
  projectId = res.json<{ project: { id: string } }>().project.id;
});

afterAll(() => t?.close());

const installedAutomation = (slug: string) => ({
  id: `installation-${slug}`,
  orgId,
  kind: 'automation' as const,
  slug,
  version: '0.1.0',
  enabled: true,
  settings: {} as JsonObject,
  installedAt: '',
  updatedAt: '',
});

const headers = () => ({ ...t.bearer(token), 'x-hive-org': orgId });

describe('integrations through the marketplace', () => {
  it('installs the app and stores declared fields in the marketplace, mappings locally', async () => {
    const res = await t.app.inject({
      method: 'PUT',
      url: '/api/automations/integrations/github',
      headers: headers(),
      payload: { enabled: true, settings: { token: 'ghp_live', webhookSecret: 'whsec', repos: [{ projectId, repo: 'acme/web' }] } },
    });
    expect(res.statusCode).toBe(200);
    const integration = res.json<{ integration: IntegrationSummary }>().integration;
    expect(integration).toMatchObject({ configured: true, enabled: true, secrets: { token: true, webhookSecret: true }, settings: { repos: [{ projectId, repo: 'acme/web' }] } });
    expect(JSON.stringify(integration)).not.toContain('ghp_live');
    expect(mp.calls.install).toBe(1);
    expect(mp.calls.patches[0]).toEqual({ token: 'ghp_live', webhookSecret: 'whsec' });
    const [row] = await t.db<{ settings: JsonObject; secrets: string | null }[]>`SELECT settings, secrets FROM automation_integrations WHERE org_id = ${orgId} AND slug = 'github'`;
    expect(row).toEqual({ settings: { repos: [{ projectId, repo: 'acme/web' }] }, secrets: null });

    await t.app.inject({ method: 'PUT', url: '/api/automations/integrations/github', headers: headers(), payload: { enabled: false, settings: { webhookSecret: '' } } });
    expect(mp.calls.patches.at(-1)).toEqual({ webhookSecret: '' });
    const after = (await t.app.inject({ method: 'GET', url: '/api/automations/integrations/github', headers: headers() })).json<{ integration: IntegrationSummary }>().integration;
    expect(after).toMatchObject({ enabled: false, secrets: { token: true, webhookSecret: false } });
    await t.app.inject({ method: 'PUT', url: '/api/automations/integrations/github', headers: headers(), payload: { enabled: true, settings: { webhookSecret: 'whsec' } } });
  });

  it('serves app tools with the project mapping applied', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://api.github.com/repos/acme/web/pulls/3');
      return new Response(JSON.stringify({ number: 3, title: 'T', body: '', html_url: 'u', state: 'open', user: { login: 'x' }, head: { ref: 'h', sha: 's' }, base: { ref: 'main' } }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const tools = await t.services.apps.tools(orgId, ['github']);
      const getPr = tools.find((x) => x.name === 'github_get_pr')!;
      const res = await getPr.handler({ number: 3 }, { orgId, actingUserId: 'u', projectId });
      expect(res.content).toMatchObject({ repo: 'acme/web', number: 3 });
      fetchMock.mockImplementationOnce(async () => new Response('{"message":"Bad credentials"}', { status: 401, headers: { 'content-type': 'application/json' } }));
      const failed = await getPr.handler({ number: 3 }, { orgId, actingUserId: 'u', projectId });
      expect(failed).toMatchObject({ isError: true });
      expect(String(failed.content)).toContain('Bad credentials');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('accepts GitHub form-encoded deliveries signed over the raw body', async () => {
    const automation = (
      await t.app.inject({
        method: 'POST',
        url: '/api/automations',
        headers: headers(),
        payload: {
          name: 'PR → message',
          trigger: { kind: 'webhook', source: 'github', event: 'pull_request.*' },
          actions: [{ kind: 'create_task', projectId: '{{projectId}}', title: 'Review: {{pr.title}}' }],
        },
      })
    ).json<{ automation: AutomationDef }>().automation;
    const created = createdTasks;
    t.services.provide('tasks', {
      async createTask(input: { title: string; projectId: string }) {
        created.push(`${input.projectId}:${input.title}`);
        return { id: '00000000-0000-4000-8000-000000000001', number: 1, title: input.title, projectId: input.projectId };
      },
    } as never);
    const payload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/web' },
      pull_request: { number: 9, title: 'Dark mode', body: null, html_url: 'h', state: 'open', user: null, head: { ref: 'a', sha: 'b' }, base: { ref: 'main' } },
    });
    const raw = `payload=${encodeURIComponent(payload)}`;
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/plugins/github/webhook?org=${orgId}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'whsec').update(raw).digest('hex')}` },
      payload: raw,
    });
    expect(res.statusCode).toBe(202);
    const { automationsInternals } = await import('./index.ts');
    await automationsInternals(t.services.automations)!.engine.idle();
    expect(created).toEqual([`${projectId}:Review: Dark mode`]);
    const runs = (await t.app.inject({ method: 'GET', url: `/api/automations/${automation.id}/runs`, headers: headers() })).json<{ runs: { status: string }[] }>().runs;
    expect(runs[0]!.status).toBe('succeeded');
  });

  it('maps GitHub repositories of projects (PLQ-451): webhooks to the project, tools to its primary repository', async () => {
    const orders = (await t.app.inject({ method: 'POST', url: '/api/projects', headers: headers(), payload: { name: 'Orders' } })).json<{ project: { id: string } }>().project.id;
    for (const payload of [
      { name: 'orders-api', source: 'acme/orders-api' },
      { name: 'orders-worker', sourceKind: 'path', source: '/srv/repos/orders-worker', githubRepo: 'acme/orders-worker' },
    ]) {
      expect((await t.app.inject({ method: 'POST', url: `/api/projects/${orders}/repos`, headers: headers(), payload })).statusCode).toBe(201);
    }
    createdTasks.length = 0;
    const created = createdTasks;
    const payload = JSON.stringify({
      action: 'opened',
      repository: { full_name: 'acme/orders-worker' },
      pull_request: { number: 4, title: 'Retry', body: null, html_url: 'h', state: 'open', user: null, head: { ref: 'a', sha: 'b' }, base: { ref: 'main' } },
    });
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/plugins/github/webhook?org=${orgId}`,
      headers: { 'content-type': 'application/json', 'x-github-event': 'pull_request', 'x-hub-signature-256': `sha256=${createHmac('sha256', 'whsec').update(payload).digest('hex')}` },
      payload,
    });
    expect(res.statusCode).toBe(202);
    const { automationsInternals } = await import('./index.ts');
    await automationsInternals(t.services.automations)!.engine.idle();
    expect(created).toEqual([`${orders}:Review: Retry`]);

    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe('https://api.github.com/repos/acme/orders-api/pulls/5');
      return new Response(JSON.stringify({ number: 5, title: 'T', body: '', html_url: 'u', state: 'open', user: { login: 'x' }, head: { ref: 'h', sha: 's' }, base: { ref: 'main' } }), {
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const getPr = (await t.services.apps.tools(orgId, ['github'])).find((x) => x.name === 'github_get_pr')!;
      expect((await getPr.handler({ number: 5 }, { orgId, actingUserId: 'u', projectId: orders })).content).toMatchObject({ repo: 'acme/orders-api' });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(await t.services.github.access(orgId, orders)).toMatchObject({ repo: 'acme/orders-api', token: 'ghp_live' });
  });

  it('an update by an installer who does not own the automation leaves it off until its owner turns it on (D153)', async () => {
    const installer = await t.login('installer@example.com', 'Ira');
    const itemDir = await mkdtemp(join(tmpdir(), 'hive-automation-'));
    const write = (instruction: string) =>
      writeFile(
        join(itemDir, 'automation.json'),
        JSON.stringify({ trigger: { kind: 'schedule', cron: '0 9 * * 1' }, actions: [{ kind: 'create_task', title: instruction, projectId }], settings: [{ key: 'note', label: 'Note' }] }),
      );
    const installation = { ...installedAutomation('weekly'), installedBy: installer.user.id };
    const original = mp.service.getInstalledItem;
    mp.service.getInstalledItem = (async (input: { orgId: string; slug: string; kind?: string }) =>
      input.kind === 'automation' ? { installation, manifest: { name: 'Weekly', automation: { entry: 'automation.json' } }, dir: itemDir } : original(input)) as typeof original;
    const current = async () => {
      await t.bus.idle();
      const res = await t.app.inject({ method: 'GET', url: '/api/automations', headers: headers() });
      return res.json<{ automations: AutomationDef[] }>().automations.find((x) => x.catalogSlug === 'weekly')!;
    };
    const updateBy = (updatedBy: string) => t.bus.emit('marketplace.updated', { installation, fromVersion: '0.1.0', updatedBy });
    try {
      await write('First');
      await t.bus.emit('marketplace.installed', { installation });
      const { id } = await current();
      const ownerId = (await t.identity.listMembers(orgId)).find((m) => m.role === 'owner')!.userId;
      const handover = await t.app.inject({ method: 'PATCH', url: `/api/automations/${id}`, headers: headers(), payload: { ownerId, enabled: true } });
      expect(handover.statusCode).toBe(200);

      await updateBy(installer.user.id);
      expect(await current()).toMatchObject({ enabled: true, ownerId });

      await write('Second');
      await updateBy(installer.user.id);
      expect(await current()).toMatchObject({ enabled: false, actions: [{ title: 'Second' }] });
      await t.bus.emit('marketplace.settings.updated', { installation, updatedBy: installer.user.id });
      expect((await current()).enabled).toBe(false);

      await t.app.inject({ method: 'PATCH', url: `/api/automations/${id}`, headers: headers(), payload: { enabled: true } });
      await write('Third');
      await updateBy(ownerId);
      expect(await current()).toMatchObject({ enabled: true, actions: [{ title: 'Third' }] });
    } finally {
      mp.service.getInstalledItem = original;
      await rm(itemDir, { recursive: true, force: true });
    }
  });

  it('turns an installed catalog automation into an automation (disabled until settings are complete)', async () => {
    const dir = new URL('../../../../../catalog/automations/sentry-bugfix/0.1.0/', import.meta.url).pathname;
    const original = mp.service.getInstalledItem;
    const installation = {
      id: 'i1',
      orgId,
      kind: 'automation' as const,
      slug: 'sentry-bugfix',
      version: '0.1.0',
      enabled: true,
      settings: {} as JsonObject,
      installedBy: (await t.identity.listMembers(orgId))[0]!.userId,
      installedAt: '',
      updatedAt: '',
    };
    mp.service.getInstalledItem = (async (input: { orgId: string; slug: string; kind?: string }) => {
      if (input.kind === 'automation') return { installation, manifest: { name: 'New Sentry error → task + bugfix workflow', description: 'Catalog', automation: { entry: 'automation.json' } }, dir };
      return original(input);
    }) as typeof original;
    try {
      await t.bus.emit('marketplace.installed', { installation });
      await t.bus.idle();
      let list = (await t.app.inject({ method: 'GET', url: '/api/automations', headers: headers() })).json<{ automations: AutomationDef[] }>().automations;
      let a = list.find((x) => x.catalogSlug === 'sentry-bugfix')!;
      expect(a).toMatchObject({ enabled: false, trigger: { kind: 'webhook', source: 'sentry', event: 'issue.created' } });
      expect(a.actions.map((x) => x.kind)).toEqual(['create_task', 'run_workflow']);

      installation.settings = { projectId };
      await t.bus.emit('marketplace.updated', { installation, fromVersion: '1.0.0', updatedBy: installation.installedBy });
      await t.bus.idle();
      list = (await t.app.inject({ method: 'GET', url: '/api/automations', headers: headers() })).json<{ automations: AutomationDef[] }>().automations;
      a = list.find((x) => x.catalogSlug === 'sentry-bugfix')!;
      expect(a.projectId).toBe(projectId);
      expect(a.actions[0]).toMatchObject({ kind: 'create_task', projectId });

      await t.bus.emit('marketplace.uninstalled', { orgId, kind: 'automation', slug: 'sentry-bugfix' });
      await t.bus.idle();
      list = (await t.app.inject({ method: 'GET', url: '/api/automations', headers: headers() })).json<{ automations: AutomationDef[] }>().automations;
      expect(list.some((x) => x.catalogSlug === 'sentry-bugfix')).toBe(false);
    } finally {
      mp.service.getInstalledItem = original;
    }
  });

  it('disconnect disables the marketplace installation', async () => {
    const res = await t.app.inject({ method: 'DELETE', url: '/api/automations/integrations/github', headers: headers() });
    expect(res.statusCode).toBe(204);
    expect(mp.installs.get(`${orgId}:github`)!.enabled).toBe(false);
    expect(await t.services.apps.tools(orgId, ['github'])).toEqual([]);
  });

  it('lists only installed apps; disconnected and unavailable ones stay listed', async () => {
    const list = async () => (await t.app.inject({ method: 'GET', url: '/api/automations/integrations', headers: headers() })).json<{ integrations: IntegrationSummary[] }>().integrations;
    expect((await list()).map((i) => [i.slug, i.available, i.enabled])).toEqual([['github', true, false]]);

    mp.installs.set(`${orgId}:jira`, { enabled: true, version: '1.0.0', settings: {} });
    try {
      expect((await list()).map((i) => [i.slug, i.available, i.enabled])).toEqual([
        ['github', true, false],
        ['jira', false, true],
      ]);
      expect((await list()).find((i) => i.slug === 'jira')).toMatchObject({ name: 'Jira', version: '1.0.0', configured: false });
    } finally {
      mp.installs.delete(`${orgId}:jira`);
    }
  });
});
