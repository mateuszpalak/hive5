import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AutomationsService, EmitTriggerInput } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createFixture, type Fixture } from './test-fixtures.ts';
import type { CatalogItemDetail, CatalogItemView, InstallationView, InstallResult, OrgItemEditable, OrgItemSummary } from './types.ts';
import './types.ts';

const GITHUB_CODE = `
import { z } from 'zod';
export default {
  kind: 'app',
  create: () => ({
    slug: 'gh',
    name: 'GH',
    settingsSchema: z.object({ token: z.string().min(1), owner: z.string().default('') }),
    settingsFields: [],
    async testConnection(ctx) { return { ok: ctx.settings.token === 'sekret', message: 'ok' }; },
    actions: {
      'gh.echo': { description: 'echo', inputSchema: z.object({ text: z.string() }), async run(ctx, input) { return { echoed: input.text, org: ctx.orgId }; } },
    },
    tools: () => [{ name: 'gh_ping', description: 'ping', inputSchema: z.object({}), handler: async () => ({ content: 'pong' }) }],
    webhook: {
      verify: (ctx, req) => req.headers['x-signature'] === ctx.settings.token,
      handle: async (_ctx, req) => [{ event: 'pull_request.opened', payload: { number: req.body.number } }],
    },
  }),
};
`;

let t: TestApp;
let fx: Fixture;
let owner: { token: string; user: { id: string } };
let member: { token: string };
let orgId: string;
const triggers: EmitTriggerInput[] = [];

const h = (token: string) => ({ authorization: `Bearer ${token}` });

beforeAll(async () => {
  fx = await createFixture();
  await fx.item('skill', 'review-checklist', '1.0.0', { description: 'Lista kontrolna review', tags: ['review'] });
  await fx.item('skill', 'security-review', '1.0.0');
  await fx.item('skill', 'perf-review', '1.0.0');
  await fx.item('app', 'gh-listing', '0.1.0', { kind: 'app', app: {}, description: 'Tylko listing' });
  await fx.item('app', 'codex', '0.1.0', { kind: 'provider', provider: { status: 'coming_soon' } });
  await fx.plugin(
    'gh',
    '1.0.0',
    {
      kind: 'app',
      app: {
        settings: [
          { key: 'token', label: 'Token', type: 'secret', required: true },
          { key: 'owner', label: 'Właściciel', type: 'string' },
        ],
      },
    },
    GITHUB_CODE,
  );
  await fx.item('agent', 'code-reviewer', '1.0.0', {
    name: 'Code Reviewer',
    description: 'Recenzje kodu',
    agent: { role: 'Reviewer', instructionsFile: 'AGENT.md', skills: ['review-checklist', 'security-review'], apps: ['gh'] },
    changelog: [{ version: '1.0.0', notes: 'Pierwsza wersja' }],
  });
  await fx.item('agent', 'needs-codex', '1.0.0', { dependencies: { apps: ['codex'] } });

  t = await createTestApp({ modules: ['marketplace'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: fx.pluginsDir } });
  // only emitTrigger is used by the marketplace (other methods belong to the automations module)
  const automations: Pick<AutomationsService, 'emitTrigger'> = {
    async emitTrigger(input) {
      triggers.push(input);
      return { runIds: [] };
    },
  };
  t.services.provide('automations', automations as AutomationsService);
  owner = await t.login('ala@example.com', 'Ala');
  member = await t.login('ola@example.com', 'Ola');
  const orgs = await t.app.inject({ method: 'GET', url: '/api/orgs', headers: h(owner.token) });
  orgId = (orgs.json() as { orgs: { id: string }[] }).orgs[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await fx?.cleanup();
});

describe('catalog', () => {
  it('lists builtin items and code plugins, with search and kind filter', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/marketplace/items', headers: h(member.token) });
    expect(res.statusCode).toBe(200);
    const items = (res.json() as { items: CatalogItemView[] }).items;
    expect(items.map((i) => `${i.kind}:${i.slug}`)).toEqual(
      expect.arrayContaining(['skill:review-checklist', 'agent:code-reviewer', 'app:gh', 'provider:codex', 'app:gh-listing']),
    );
    expect(items.find((i) => i.slug === 'gh')?.codeAvailable).toBe(true);
    expect(items.find((i) => i.slug === 'gh-listing')?.codeAvailable).toBe(false);
    expect(items.find((i) => i.slug === 'codex')?.installable).toBe(false);

    const search = await t.app.inject({ method: 'GET', url: '/api/marketplace/items?q=lista%20kontrolna', headers: h(member.token) });
    expect((search.json() as { items: CatalogItemView[] }).items.map((i) => i.slug)).toEqual(['review-checklist']);

    const skills = await t.app.inject({ method: 'GET', url: '/api/marketplace/items?kind=skill', headers: h(member.token) });
    expect((skills.json() as { items: CatalogItemView[] }).items.every((i) => i.kind === 'skill')).toBe(true);
  });

  it('returns item detail with content, dependencies and changelog', async () => {
    const res = await t.app.inject({ method: 'GET', url: '/api/marketplace/items/agent/code-reviewer', headers: h(member.token) });
    expect(res.statusCode).toBe(200);
    const { item } = res.json() as { item: CatalogItemDetail };
    expect(item.entry).toBe('AGENT.md');
    expect(item.content).toContain('code-reviewer');
    expect(item.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(item.dependencies.map((d) => `${d.kind}:${d.slug}`).sort()).toEqual(['app:gh', 'skill:review-checklist', 'skill:security-review']);
    expect(item.changelog[0]?.notes).toBe('Pierwsza wersja');
    expect((item.manifest as { agent: { instructions?: string } }).agent.instructions).toContain('Jesteś agentem');

    const missing = await t.app.inject({ method: 'GET', url: '/api/marketplace/items/agent/nope', headers: h(member.token) });
    expect(missing.statusCode).toBe(404);
  });
});

describe('installations', () => {
  it('only admins can install', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/marketplace/installations', headers: h(member.token), payload: { kind: 'skill', slug: 'perf-review' } });
    expect(res.statusCode).toBe(403);
  });

  it('plans and installs an agent with its skills and apps', async () => {
    const plan = await t.app.inject({ method: 'GET', url: '/api/marketplace/items/agent/code-reviewer/plan', headers: h(owner.token) });
    expect((plan.json() as { steps: { slug: string; action: string }[] }).steps.map((s) => `${s.slug}:${s.action}`)).toEqual([
      'review-checklist:install',
      'security-review:install',
      'gh:install',
      'code-reviewer:install',
    ]);

    const installed = t.bus.waitFor('marketplace.installed', (p) => p.installation.slug === 'code-reviewer');
    const res = await t.app.inject({ method: 'POST', url: '/api/marketplace/installations', headers: h(owner.token), payload: { kind: 'agent', slug: 'code-reviewer' } });
    expect(res.statusCode).toBe(201);
    const body = res.json() as InstallResult;
    expect(body.installation).toMatchObject({ kind: 'agent', slug: 'code-reviewer', version: '1.0.0', explicit: true, enabled: true });
    await installed;

    const list = await t.app.inject({ method: 'GET', url: '/api/marketplace/installations', headers: h(member.token) });
    const all = (list.json() as { installations: InstallationView[] }).installations;
    expect(all.map((i) => `${i.kind}:${i.slug}:${i.explicit}`).sort()).toEqual([
      'agent:code-reviewer:true',
      'app:gh:false',
      'skill:review-checklist:false',
      'skill:security-review:false',
    ]);

    const item = await t.services.marketplace.getInstalledItem({ orgId, kind: 'skill', slug: 'review-checklist' });
    expect(item && existsSync(join(item.dir, 'SKILL.md'))).toBe(true);
  });

  it('refuses dependencies that are not available yet', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/marketplace/installations', headers: h(owner.token), payload: { kind: 'agent', slug: 'needs-codex' } });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('unavailable');
  });

  it('stores app secrets encrypted, never returns them and exposes them to the plugin', async () => {
    const res = await t.app.inject({
      method: 'PATCH',
      url: '/api/marketplace/installations/app/gh',
      headers: h(owner.token),
      payload: { settings: { token: 'sekret', owner: 'acme' } },
    });
    expect(res.statusCode).toBe(200);
    const { installation } = res.json() as { installation: InstallationView };
    expect(installation.settings).toEqual({ owner: 'acme' });
    expect(installation.secretsSet).toEqual(['token']);
    expect(JSON.stringify(res.json())).not.toContain('sekret');

    const [row] = await t.db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM installations WHERE slug = 'gh'`;
    expect(JSON.stringify(row?.settings)).not.toContain('sekret');
    expect(await t.services.marketplace.getAppSettings({ orgId, slug: 'gh' })).toEqual({ token: 'sekret', owner: 'acme' });

    const bad = await t.app.inject({ method: 'PATCH', url: '/api/marketplace/installations/app/gh', headers: h(owner.token), payload: { settings: { nope: 'x' } } });
    expect(bad.statusCode).toBe(400);

    const test = await t.app.inject({ method: 'POST', url: '/api/marketplace/installations/app/gh/test', headers: h(owner.token) });
    expect((test.json() as { result: { ok: boolean } }).result.ok).toBe(true);

    const settings = await t.app.inject({ method: 'GET', url: '/api/marketplace/installations/app/gh/settings', headers: h(owner.token) });
    expect(settings.json()).toMatchObject({ settings: { owner: 'acme' }, secretsSet: ['token'] });
    expect((settings.json() as { fields: unknown[] }).fields).toHaveLength(2);
  });

  it('runs app actions and tools for other modules', async () => {
    expect(await t.services.marketplace.runAppAction({ orgId, action: 'gh.echo', input: { text: 'hej' } })).toEqual({ echoed: 'hej', org: orgId });
    const tools = await t.services.marketplace.getAppTools({ orgId, slug: 'gh' });
    expect(tools.map((x) => x.name)).toEqual(['gh_ping']);
  });

  it('accepts verified webhooks and forwards events to automations', async () => {
    const bad = await t.app.inject({
      method: 'POST',
      url: `/webhooks/gh/${orgId}`,
      headers: { 'content-type': 'application/json', 'x-signature': 'zly' },
      payload: JSON.stringify({ number: 7 }),
    });
    expect(bad.statusCode).toBe(401);
    const ok = await t.app.inject({
      method: 'POST',
      url: `/webhooks/gh/${orgId}`,
      headers: { 'content-type': 'application/json', 'x-signature': 'sekret' },
      payload: JSON.stringify({ number: 7 }),
    });
    expect(ok.statusCode).toBe(202);
    expect(triggers).toContainEqual({ orgId, kind: 'webhook', source: 'gh', event: 'pull_request.opened', payload: { number: 7 } });
    const unknown = await t.app.inject({ method: 'POST', url: `/webhooks/nope/${orgId}`, payload: '{}', headers: { 'content-type': 'application/json' } });
    expect(unknown.statusCode).toBe(404);
  });

  it('blocks uninstalling a dependency and removes orphans with the dependent', async () => {
    const blocked = await t.app.inject({ method: 'DELETE', url: '/api/marketplace/installations/skill/security-review', headers: h(owner.token) });
    expect(blocked.statusCode).toBe(409);
    expect((blocked.json() as { error: { message: string } }).error.message).toContain('Code Reviewer');

    // explicitly installed skill survives the autoremove
    await t.app.inject({ method: 'POST', url: '/api/marketplace/installations', headers: h(owner.token), payload: { kind: 'skill', slug: 'review-checklist' } });
    const res = await t.app.inject({ method: 'DELETE', url: '/api/marketplace/installations/agent/code-reviewer', headers: h(owner.token) });
    expect(res.statusCode).toBe(200);
    const removed = (res.json() as { removed: { slug: string }[] }).removed.map((r) => r.slug).sort();
    expect(removed).toEqual(['code-reviewer', 'gh', 'security-review']);
    const left = await t.services.marketplace.getInstalled({ orgId });
    expect(left.map((i) => i.slug)).toEqual(['review-checklist']);
  });

  it('detects updates with changelog and updates with new dependencies', async () => {
    await t.app.inject({ method: 'POST', url: '/api/marketplace/installations', headers: h(owner.token), payload: { kind: 'agent', slug: 'code-reviewer' } });
    await fx.item('agent', 'code-reviewer', '1.1.0', {
      name: 'Code Reviewer',
      agent: { role: 'Reviewer', instructionsFile: 'AGENT.md', skills: ['review-checklist', 'security-review', 'perf-review'], apps: ['gh'] },
      changelog: [
        { version: '1.1.0', notes: 'Recenzja wydajności' },
        { version: '1.0.0', notes: 'Pierwsza wersja' },
      ],
    });
    const reload = await t.app.inject({ method: 'POST', url: '/api/marketplace/catalog/reload', headers: h(owner.token) });
    expect(reload.statusCode).toBe(200);

    const updates = await t.app.inject({ method: 'GET', url: '/api/marketplace/updates', headers: h(member.token) });
    expect((updates.json() as { updates: InstallationView[] }).updates.map((u) => `${u.slug}:${u.latestVersion}`)).toEqual(['code-reviewer:1.1.0']);
    const detail = await t.app.inject({ method: 'GET', url: '/api/marketplace/items/agent/code-reviewer', headers: h(member.token) });
    const { item } = detail.json() as { item: CatalogItemDetail };
    expect(item.updateAvailable).toBe(true);
    expect(item.changelogSinceInstalled.map((c) => c.version)).toEqual(['1.1.0']);

    const updated = t.bus.waitFor('marketplace.updated', (p) => p.installation.slug === 'code-reviewer');
    const res = await t.app.inject({ method: 'POST', url: '/api/marketplace/installations/agent/code-reviewer/update', headers: h(owner.token), payload: {} });
    expect(res.statusCode).toBe(200);
    const body = res.json() as InstallResult;
    expect(body.installation.version).toBe('1.1.0');
    expect(body.steps.find((s) => s.slug === 'perf-review')?.action).toBe('install');
    expect((await updated).fromVersion).toBe('1.0.0');
  });
});

describe('org items', () => {
  let draft: OrgItemEditable;

  it('creates a skill draft that is not listed until published', async () => {
    const res = await t.app.inject({
      method: 'POST',
      url: '/api/marketplace/org-items',
      headers: h(member.token),
      payload: { kind: 'skill', name: 'Nasze code review', description: 'Jak robimy review w zespole', content: '# Zasady\n\nMałe PR-y.', tags: ['review'] },
    });
    expect(res.statusCode).toBe(201);
    draft = (res.json() as { item: OrgItemEditable }).item;
    expect(draft).toMatchObject({ slug: 'nasze-code-review', version: '0.1.0', status: 'draft', content: '# Zasady\n\nMałe PR-y.' });
    expect(draft.files['SKILL.md']).toMatch(/^---\nname: nasze-code-review\ndescription: Jak robimy review w zespole\n---/);

    const list = await t.app.inject({ method: 'GET', url: '/api/marketplace/items?kind=skill', headers: h(member.token) });
    expect((list.json() as { items: CatalogItemView[] }).items.some((i) => i.slug === 'nasze-code-review')).toBe(false);
  });

  it('validates content and slug collisions', async () => {
    const noDesc = await t.app.inject({ method: 'POST', url: '/api/marketplace/org-items', headers: h(member.token), payload: { kind: 'skill', name: 'Bez opisu', content: 'x' } });
    expect(noDesc.statusCode).toBe(400);
    const builtin = await t.app.inject({
      method: 'POST',
      url: '/api/marketplace/org-items',
      headers: h(member.token),
      payload: { kind: 'skill', slug: 'review-checklist', name: 'X', description: 'x', content: 'x' },
    });
    expect(builtin.statusCode).toBe(409);
    const badWorkflow = await t.app.inject({
      method: 'POST',
      url: '/api/marketplace/org-items',
      headers: h(member.token),
      payload: { kind: 'workflow', name: 'Zły', content: JSON.stringify({ nodes: [], edges: [] }) },
    });
    expect(badWorkflow.statusCode).toBe(400);
  });

  it('edits the draft, publishes it and installs it from the org marketplace', async () => {
    const other = await t.login('ela@example.com', 'Ela');
    const forbidden = await t.app.inject({ method: 'PATCH', url: `/api/marketplace/org-items/${draft.id}`, headers: h(other.token), payload: { content: 'x' } });
    expect(forbidden.statusCode).toBe(403);

    const edit = await t.app.inject({ method: 'PATCH', url: `/api/marketplace/org-items/${draft.id}`, headers: h(member.token), payload: { content: '# Zasady\n\nMałe PR-y, szybkie review.' } });
    expect(edit.statusCode).toBe(200);

    const published = t.bus.waitFor('marketplace.item.published', (p) => p.slug === 'nasze-code-review');
    const pub = await t.app.inject({ method: 'POST', url: `/api/marketplace/org-items/${draft.id}/publish`, headers: h(member.token), payload: { notes: 'Start' } });
    expect(pub.statusCode).toBe(200);
    expect((pub.json() as { item: OrgItemEditable }).item.status).toBe('published');
    await published;

    const again = await t.app.inject({ method: 'PATCH', url: `/api/marketplace/org-items/${draft.id}`, headers: h(member.token), payload: { content: 'x' } });
    expect(again.statusCode).toBe(409);

    const list = await t.app.inject({ method: 'GET', url: '/api/marketplace/items?kind=skill&q=zespole', headers: h(member.token) });
    const items = (list.json() as { items: CatalogItemView[] }).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ slug: 'nasze-code-review', source: 'org', latestVersion: '0.1.0' });

    const inst = await t.app.inject({ method: 'POST', url: '/api/marketplace/installations', headers: h(owner.token), payload: { kind: 'skill', slug: 'nasze-code-review' } });
    expect(inst.statusCode).toBe(201);
    expect((inst.json() as InstallResult).installation.source).toBe('org');
    const item = await t.services.marketplace.getInstalledItem({ orgId, kind: 'skill', slug: 'nasze-code-review' });
    expect(await readFile(join(item!.dir, 'SKILL.md'), 'utf8')).toContain('szybkie review');
  });

  it('creates a new version and offers it as an update', async () => {
    const res = await t.app.inject({ method: 'POST', url: '/api/marketplace/org-items/skill/nasze-code-review/versions', headers: h(member.token), payload: { bump: 'minor' } });
    expect(res.statusCode).toBe(201);
    const next = (res.json() as { item: OrgItemEditable }).item;
    expect(next).toMatchObject({ version: '0.2.0', status: 'draft' });
    await t.app.inject({ method: 'PATCH', url: `/api/marketplace/org-items/${next.id}`, headers: h(member.token), payload: { content: '# v2' } });
    await t.app.inject({ method: 'POST', url: `/api/marketplace/org-items/${next.id}/publish`, headers: h(member.token), payload: { notes: 'Druga' } });

    const detail = await t.app.inject({ method: 'GET', url: '/api/marketplace/items/skill/nasze-code-review', headers: h(member.token) });
    const { item } = detail.json() as { item: CatalogItemDetail };
    expect(item.updateAvailable).toBe(true);
    expect(item.changelog.map((c) => c.notes)).toEqual(['Druga', 'Start']);

    const summary = await t.app.inject({ method: 'GET', url: '/api/marketplace/org-items', headers: h(member.token) });
    const [s] = (summary.json() as { items: OrgItemSummary[] }).items;
    expect(s).toMatchObject({ slug: 'nasze-code-review', latestPublished: '0.2.0', draft: null, installedVersion: '0.1.0' });

    const del = await t.app.inject({ method: 'DELETE', url: '/api/marketplace/org-items/skill/nasze-code-review', headers: h(member.token) });
    expect(del.statusCode).toBe(409);
  });
});
