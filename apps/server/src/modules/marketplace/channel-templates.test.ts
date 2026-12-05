import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  BUILTIN_CHANNEL_TEMPLATES,
  channelTemplateSpecSchema,
  templateVariables,
  type Agent,
  type AgentsService,
  type CanvasDocument,
  type WorkflowDefinition,
  type WorkflowsService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { dependenciesOf, loadCatalog } from './catalog.ts';
import { BUILTIN_TEMPLATE_VARIABLES, channelTemplateManifestSchema, channelTemplateProblems, parseCatalogManifest } from './channel-template.ts';
import { planInstall } from './resolver.ts';
import { channelNameFrom, formVariables, localDate, renderTemplate, tidyLine, type ChannelTemplateView, type CreateFromTemplateResult } from './template-channels.ts';
import { createFixture, REPO_ROOT, type Fixture } from './test-fixtures.ts';
import type { CatalogItemView, InstallationView } from './types.ts';
import './types.ts';

const spec = (over: Record<string, unknown> = {}) => channelTemplateSpecSchema.parse({ namePattern: 'inc-{{date}}-{{name}}', ...over });

describe('channel template helpers', () => {
  it('parses channel-template manifests next to the plugin-sdk kinds', () => {
    const m = parseCatalogManifest({ kind: 'channel-template', slug: 'x', name: 'X', version: '1.0.0', channelTemplate: { namePattern: '{{name}}' } });
    expect(m.kind).toBe('channel-template');
    expect(parseCatalogManifest({ kind: 'skill', slug: 's', name: 'S', version: '1.0.0' }).kind).toBe('skill');
    expect(() => parseCatalogManifest({ kind: 'channel-template', slug: 'x', name: 'X', version: '1.0.0' })).toThrow();
  });

  it('reports unknown variables, a missing canvas file and {{channel}} in the name pattern', () => {
    expect(channelTemplateProblems(spec({ variables: [{ key: 'sev', label: 'Ważność' }], topic: '{{sev}} {{owner}}' }), null)).toEqual([]);
    expect(channelTemplateProblems(spec({ topic: '{{sev}}' }), null)).toEqual(['Unknown variable {{sev}} in the channel topic']);
    expect(channelTemplateProblems(spec({ namePattern: '{{channel}}' }), null)).toEqual(['The name pattern cannot use {{channel}}']);
    expect(channelTemplateProblems(spec({ canvas: { title: 'T', entry: 'CANVAS.md' } }), null)).toEqual(['Missing file CANVAS.md']);
    expect(channelTemplateProblems(spec({ canvas: { title: '{{x}}', entry: 'CANVAS.md' } }), '# {{channel}} {{y}}')).toEqual([
      'Unknown variable {{x}} in the starting document',
      'Unknown variable {{y}} in the starting document',
    ]);
  });

  it('makes channel names from Polish text', () => {
    expect(channelNameFrom('inc-2026-11-26-Płatności kartą nie działają!')).toBe('inc-2026-11-26-platnosci-karta-nie-dzialaja');
    expect(channelNameFrom('  ---  ')).toBe('kanal');
    expect(channelNameFrom('x'.repeat(100))).toHaveLength(80);
  });

  it('asks for the built-in name only when the template uses it', () => {
    expect(formVariables(spec(), '').map((v) => [v.key, v.builtin])).toEqual([['name', true]]);
    expect(formVariables(spec({ namePattern: 'sprint-{{n}}', variables: [{ key: 'n', label: 'Numer', required: true }] }), '').map((v) => v.key)).toEqual(['n']);
    expect(formVariables(spec({ variables: [{ key: 'name', label: 'Tytuł', required: true }] }), '')[0]).toMatchObject({ label: 'Tytuł', builtin: false });
  });

  it('renders name, topic and canvas with built-in variables and defaults', () => {
    const s = spec({
      topic: '{{severity}}: {{name}}',
      variables: [{ key: 'severity', label: 'Ważność', default: 'SEV-2' }],
      canvas: { title: 'Incydent: {{name}}', body: '# {{name}}\n{{owner}} {{date}} #{{channel}} {{project}} {{unknown}}' },
    });
    const r = renderTemplate(s, s.canvas!.body!, { variables: { name: 'Awaria płatności' }, creator: 'Ala', project: null, now: new Date(2026, 10, 26, 12) });
    expect(r).toEqual({
      channelName: 'inc-2026-11-26-awaria-platnosci',
      topic: 'SEV-2: Awaria płatności',
      canvas: { title: 'Incydent: Awaria płatności', body: '# Awaria płatności\nAla 2026-11-26 #inc-2026-11-26-awaria-platnosci – {{unknown}}' },
      missing: [],
    });
    expect(renderTemplate(s, '', { variables: {}, creator: 'Ala', project: null }).missing).toEqual(['name']);
    expect(renderTemplate(s, '', { variables: { name: 'x' }, creator: 'Ala', project: 'Sklep', nameOverride: 'Mój Kanał' }).channelName).toBe('moj-kanal');
  });
});

describe('template rendering details', () => {
  it('{{date}} is today in the creator’s time zone; defaults may use it', () => {
    // 23:30 UTC on 26 Nov is already 27 Nov in Warsaw
    const now = new Date(Date.UTC(2026, 10, 26, 23, 30));
    expect(localDate(now, 'Europe/Warsaw')).toBe('2026-11-27');
    expect(localDate(now, 'America/New_York')).toBe('2026-11-26');
    expect(localDate(now, 'No/Such')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const s = spec({
      namePattern: 'sprint-{{n}}',
      variables: [
        { key: 'n', label: 'N', required: true },
        { key: 'start', label: 'Początek', type: 'date', default: '{{date}}' },
      ],
      canvas: { title: 'x', body: '- {{start}}: start' },
    });
    expect(renderTemplate(s, s.canvas!.body!, { variables: { n: '4' }, creator: 'Ala', project: null, now, timeZone: 'Europe/Warsaw' }).canvas!.body).toBe('- 2026-11-27: start');
    expect(renderTemplate(s, s.canvas!.body!, { variables: { n: '4', start: '2026-11-30' }, creator: 'Ala', project: null, now }).canvas!.body).toBe('- 2026-11-30: start');
  });

  it('leaves empty variables out of the topic and marks them in the document', () => {
    const s = spec({
      namePattern: 'sprint-{{n}}',
      topic: 'Sprint {{n}} ({{start}} – {{end}}): {{goal}}',
      variables: [
        { key: 'n', label: 'N', required: true },
        { key: 'start', label: 'P' },
        { key: 'end', label: 'K' },
        { key: 'goal', label: 'Cel', required: true },
      ],
      canvas: { title: 'Plan {{n}}', body: '**Termin:** {{start}} – {{end}}' },
    });
    const r = (variables: Record<string, string>) => renderTemplate(s, s.canvas!.body!, { variables, creator: 'Ala', project: null });
    expect(r({ n: '4' }).topic).toBe('Sprint 4');
    expect(r({ n: '4', start: '2026-11-30' }).topic).toBe('Sprint 4 (from 2026-11-30)');
    expect(r({ n: '4', end: '2026-12-11', goal: 'BLIK' }).topic).toBe('Sprint 4 (until 2026-12-11): BLIK');
    expect(r({ n: '4', start: '2026-11-30', end: '2026-12-11', goal: 'BLIK' }).topic).toBe('Sprint 4 (2026-11-30 – 2026-12-11): BLIK');
    expect(r({ n: '4' }).canvas!.body).toBe('**Termin:** to be decided – to be decided');
    expect(tidyLine('Incydent SEV-2: Awaria · koordynuje ')).toBe('Incydent SEV-2: Awaria · koordynuje');
    expect(tidyLine('Kanał projektu X: ')).toBe('Kanał projektu X');
  });
});

describe('built-in channel templates (catalog/channel-templates)', async () => {
  const { index, errors } = await loadCatalog({ catalogDir: resolve(REPO_ROOT, 'catalog'), pluginsDir: resolve(REPO_ROOT, 'plugins') });

  it('loads Incident, New feature, Sprint and Project without errors', () => {
    expect(errors.filter((e) => e.dir.includes('channel-templates'))).toEqual([]);
    expect(
      index
        .latestAll('channel-template')
        .map((v) => v.slug)
        .sort(),
    ).toEqual([...BUILTIN_CHANNEL_TEMPLATES].sort());
    const names = Object.fromEntries(index.latestAll('channel-template').map((v) => [v.slug, v.manifest.name]));
    expect(names).toEqual({ incident: 'Incident', feature: 'New feature', sprint: 'Sprint', 'project-home': 'Project' });
  });

  it('match the PLAN: agents, workflows, TTL and canvas sections', async () => {
    const get = (slug: string) => channelTemplateManifestSchema.parse(index.latest('channel-template', slug)!.raw).channelTemplate;
    const canvas = async (slug: string) => readFile(join(index.latest('channel-template', slug)!.dir, 'CANVAS.md'), 'utf8');
    expect(get('incident')).toMatchObject({ type: 'incident', ttlDays: 7, agents: ['bug-triager'] });
    for (const heading of ['## Timeline', '## Impact', '## Cause', '## Action items']) expect(await canvas('incident')).toContain(heading);
    expect(get('feature')).toMatchObject({ type: 'feature', agents: ['product-discovery', 'tech-planner'], workflows: ['feature-delivery'], ttlDays: null });
    expect(await canvas('feature')).toContain('## Acceptance criteria');
    expect(get('sprint')).toMatchObject({ type: 'sprint' });
    expect(await canvas('sprint')).toContain('## Sprint goal');
    expect(get('project-home')).toMatchObject({ type: 'project', ttlDays: null });
    expect(await canvas('project-home')).toContain('## Working rules');
  });

  it('declare every variable they use and resolve all dependencies', async () => {
    for (const v of index.latestAll('channel-template')) {
      const s = channelTemplateManifestSchema.parse(v.raw).channelTemplate;
      const text = `${s.namePattern} ${s.topic} ${s.canvas?.title ?? ''} ${await readFile(join(v.dir, 'CANVAS.md'), 'utf8')}`;
      const known = new Set<string>([...BUILTIN_TEMPLATE_VARIABLES, ...s.variables.map((x) => x.key)]);
      for (const name of templateVariables(text)) expect(known.has(name), `${v.slug}: {{${name}}}`).toBe(true);
      const deps = dependenciesOf(v).map((d) => `${d.kind}:${d.slug}`);
      for (const a of s.agents) expect(deps).toContain(`agent:${a}`);
      for (const w of s.workflows) expect(deps).toContain(`workflow:${w}`);
      const steps = planInstall(index, new Map(), { kind: 'channel-template', slug: v.slug });
      expect(steps.at(-1)).toMatchObject({ kind: 'channel-template', slug: v.slug, requiredBy: null });
    }
    const incident = planInstall(index, new Map(), { kind: 'channel-template', slug: 'incident' }).map((s) => `${s.kind}:${s.slug}`);
    expect(incident).toEqual(expect.arrayContaining(['agent:bug-triager', 'workflow:bugfix-sentry']));
  });
});

// ---- API flow ------------------------------------------------------------------------------

let t: TestApp;
let fx: Fixture;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
const AGENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const WORKFLOW_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

describe('"New channel from a template" API', () => {
  beforeAll(async () => {
    fx = await createFixture();
    await fx.item('agent', 'triager', '1.0.0', { name: 'Triager' });
    await fx.item('workflow', 'fix', '1.0.0', { name: 'Poprawka' });
    await fx.item(
      'channel-template',
      'inc',
      '1.0.0',
      {
        name: 'Incydent',
        icon: '🚨',
        channelTemplate: {
          type: 'incident',
          namePattern: 'inc-{{name}}',
          topic: '{{severity}}: {{name}}',
          variables: [
            { key: 'name', label: 'Czego dotyczy?', required: true },
            { key: 'severity', label: 'Ważność', default: 'SEV-2' },
          ],
          canvas: { title: 'Incydent: {{name}}', entry: 'CANVAS.md' },
          agents: ['triager'],
          workflows: ['fix'],
          ttlDays: 7,
        },
      },
      { 'CANVAS.md': '# {{name}}\n\nKoordynuje {{owner}} na #{{channel}}.\n\n## Oś czasu\n' },
    );
    await fx.item('automation', 'standup', '1.0.0');
    await fx.item('channel-template', 'plain', '1.0.0', { name: 'Plain', channelTemplate: { namePattern: 'plain-{{name}}', visibility: 'private' } }, {});

    t = await createTestApp({ modules: ['marketplace', 'chat', 'canvas'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: fx.pluginsDir } });
    const a = await t.login('ala@example.com', 'Ala');
    const b = await t.login('bob@example.com', 'Bob');
    ala = { token: a.token, id: a.user.id };
    bob = { token: b.token, id: b.user.id };
    orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
    const agent = { id: AGENT_ID, orgId, slug: 'triager', name: 'Triager' } as Agent;
    const agents: Partial<AgentsService> = {
      getAgent: async (id) => (id === AGENT_ID ? agent : null),
      getAgentBySlug: async (_o, slug) => (slug === 'triager' ? agent : null),
      listAgents: async () => [agent],
    };
    t.services.provide('agents', agents as AgentsService);
    const workflows: Partial<WorkflowsService> = {
      getDefinitionBySlug: async (_o, slug) => (slug === 'fix' ? ({ id: WORKFLOW_ID, slug, name: 'Poprawka' } as WorkflowDefinition) : null),
    };
    t.services.provide('workflows', workflows as WorkflowsService);
  });

  afterAll(async () => {
    await t?.close();
    await fx?.cleanup();
  });

  it('lists templates (not installed yet) with their form variables and canvas', async () => {
    const res = await api<{ templates: ChannelTemplateView[] }>('GET', '/api/marketplace/channel-templates', bob.token);
    expect(res.status).toBe(200);
    const inc = res.body.templates.find((x) => x.slug === 'inc')!;
    expect(inc).toMatchObject({
      name: 'Incydent',
      installedVersion: null,
      ttlDays: 7,
      visibility: 'public',
      agents: [{ slug: 'triager', name: 'Triager' }],
      workflows: [{ slug: 'fix', name: 'Poprawka' }],
      canvas: { title: 'Incydent: {{name}}', body: expect.stringContaining('## Oś czasu') },
    });
    expect(inc.variables.map((v) => v.key)).toEqual(['name', 'severity']);
    const plain = res.body.templates.find((x) => x.slug === 'plain')!;
    expect(plain.variables).toEqual([expect.objectContaining({ key: 'name', builtin: true })]);
    expect(plain.canvas).toBeNull();
  });

  it('shows channel templates as a marketplace kind', async () => {
    const res = await api<{ items: CatalogItemView[] }>('GET', '/api/marketplace/items?kind=channel-template', bob.token);
    expect(res.body.items.map((i) => i.slug).sort()).toEqual(['inc', 'plain']);
    const all = await api<{ items: CatalogItemView[] }>('GET', '/api/marketplace/items', bob.token);
    expect(all.body.items.some((i) => i.kind === 'channel-template')).toBe(true);
    // `channel-template` is a contract kind (MARKETPLACE_KINDS); the service lists it too
    expect((await t.services.marketplace.list({ orgId })).some((i) => i.kind === 'channel-template')).toBe(true);
    const detail = await api<{ item: { content: string; entry: string } }>('GET', '/api/marketplace/items/channel-template/inc', bob.token);
    expect(detail.body.item).toMatchObject({ entry: 'CANVAS.md', content: expect.stringContaining('{{owner}}') });
  });

  it('previews the rendered channel', async () => {
    const res = await api<{ preview: { channelName: string; topic: string; canvas: { title: string; body: string }; missing: string[] } }>(
      'POST',
      '/api/marketplace/channel-templates/preview',
      bob.token,
      { slug: 'inc', variables: { name: 'Płatności nie działają' } },
    );
    expect(res.body.preview).toMatchObject({ channelName: 'inc-platnosci-nie-dzialaja', topic: 'SEV-2: Płatności nie działają', missing: [] });
    expect(res.body.preview.canvas.body).toContain('Koordynuje Bob na #inc-platnosci-nie-dzialaja.');
  });

  it('a member installs a template on the fly when creating a channel from it (D74)', async () => {
    const res = await api<CreateFromTemplateResult>('POST', '/api/marketplace/channels/from-template', bob.token, { slug: 'plain', variables: { name: 'Bob notes' } });
    expect(res.status).toBe(201);
    expect(res.body.channel.name).toBe('plain-bob-notes');
    const installed = await api<{ installations: InstallationView[] }>('GET', '/api/marketplace/installations?kind=channel-template', bob.token);
    expect(installed.body.installations).toEqual([expect.objectContaining({ slug: 'plain', installedBy: bob.id })]);
    const [audit] = await t.db<{ actorId: string }[]>`SELECT actor_id FROM audit_log WHERE org_id = ${orgId} AND action = 'marketplace.install' AND target = 'channel-template:plain'`;
    expect(audit?.actorId).toBe(bob.id);
  });

  it('an admin creates a channel: installs the template, adds agents, writes the canvas, pins workflows', async () => {
    const missing = await api<{ error: { message: string } }>('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'inc', variables: {} });
    expect(missing.status).toBe(400);

    const res = await api<CreateFromTemplateResult>('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'inc', variables: { name: 'Awaria API' } });
    expect(res.status).toBe(201);
    const r = res.body;
    expect(r.channel.name).toBe('inc-awaria-api');
    expect(r.agents).toEqual([{ slug: 'triager', id: AGENT_ID }]);
    expect(r.pins).toEqual([expect.objectContaining({ kind: 'workflow', slug: 'fix', refId: WORKFLOW_ID, label: 'Poprawka', position: 0 })]);
    expect(r.canvas).toMatchObject({ revision: 1, title: 'Incydent: Awaria API', body: expect.stringContaining('Koordynuje Ala na #inc-awaria-api.') });

    const installed = await api<{ installations: InstallationView[] }>('GET', '/api/marketplace/installations?kind=channel-template', ala.token);
    expect(installed.body.installations.map((i) => i.slug)).toEqual(['inc', 'plain']);

    const channel = await t.services.chat.getChannel(r.channel.id);
    expect(channel).toMatchObject({ kind: 'public', topic: 'SEV-2: Awaria API' });
    // TTL is applied when the chat module supports it (PLAN §15.1 p.5), otherwise reported
    if (channel?.ttlDays === 7) expect(r.ttlDays).toBe(7);
    else expect(r.warnings.join(' ')).toContain('channel lifetime');
    const members = await t.db<{ memberKind: string; memberId: string }[]>`SELECT member_kind, member_id FROM chat_channel_members WHERE channel_id = ${r.channel.id}`;
    expect(members).toEqual(
      expect.arrayContaining([
        { memberKind: 'agent', memberId: AGENT_ID },
        { memberKind: 'user', memberId: ala.id },
      ]),
    );

    const canvas = await api<{ canvas: CanvasDocument }>('GET', `/api/canvas/channels/${r.channel.id}`, bob.token);
    expect(canvas.body.canvas.revision).toBe(1);

    const pins = await api<{ pins: unknown[]; template: { slug: string; version: string; name: string } }>('GET', `/api/marketplace/channels/${r.channel.id}/pins`, bob.token);
    expect(pins.body.template).toMatchObject({ slug: 'inc', version: '1.0.0', name: 'Incydent' });
    expect(pins.body.pins).toHaveLength(1);
  });

  it('suffixes a taken generated name and keeps an explicit one', async () => {
    const again = await api<CreateFromTemplateResult>('POST', '/api/marketplace/channels/from-template', bob.token, { slug: 'inc', variables: { name: 'Awaria API' } });
    expect(again.status).toBe(201);
    expect(again.body.channel.name).toBe('inc-awaria-api-2');
    expect(again.body.canvas?.body).toContain('#inc-awaria-api-2');
    const explicit = await api('POST', '/api/marketplace/channels/from-template', bob.token, { slug: 'inc', variables: { name: 'Awaria API' }, name: 'inc-awaria-api' });
    expect(explicit.status).toBe(400);
  });

  it('only channel writers unpin; readers of a private channel only', async () => {
    const r = await api<CreateFromTemplateResult>('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'inc', variables: { name: 'To unpin' } });
    const pinId = (r.body.pins[0] as { id: string }).id;
    expect((await api('DELETE', `/api/marketplace/channels/${r.body.channel.id}/pins/${pinId}`, bob.token)).status).toBe(200);
    expect((await api('DELETE', `/api/marketplace/channels/${r.body.channel.id}/pins/${pinId}`, bob.token)).status).toBe(404);

    const priv = await api<CreateFromTemplateResult>('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'plain', variables: { name: 'Tajne' } });
    expect(priv.status).toBe(201);
    expect(priv.body.canvas).toBeNull();
    expect((await t.services.chat.getChannel(priv.body.channel.id))?.kind).toBe('private');
    expect((await api('GET', `/api/marketplace/channels/${priv.body.channel.id}/pins`, bob.token)).status).toBe(404);
  });

  it('a member configures their automation only with channels they can read (D74)', async () => {
    expect((await api('POST', '/api/marketplace/installations', bob.token, { kind: 'automation', slug: 'standup' })).status).toBe(201);
    const [secret] = await t.db<{ id: string }[]>`SELECT id FROM chat_channels WHERE org_id = ${orgId} AND name = 'plain-tajne'`;
    const [open] = await t.db<{ id: string }[]>`SELECT id FROM chat_channels WHERE org_id = ${orgId} AND name = 'inc-awaria-api'`;
    const hidden = await api('PATCH', '/api/marketplace/installations/automation/standup', bob.token, { settings: { channelId: secret!.id } });
    expect(hidden.status).toBe(400);
    const readable = await api('PATCH', '/api/marketplace/installations/automation/standup', bob.token, { settings: { channelId: open!.id } });
    expect(readable.status).toBe(200);
  });

  it('refuses a disabled template and a version that is not installed', async () => {
    expect((await api('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'inc', version: '9.9.9', variables: { name: 'x' } })).status).toBe(400);
    await api('PATCH', '/api/marketplace/installations/channel-template/inc', ala.token, { enabled: false });
    expect((await api('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'inc', variables: { name: 'x' } })).status).toBe(409);
    await api('PATCH', '/api/marketplace/installations/channel-template/inc', ala.token, { enabled: true });
    expect((await api('POST', '/api/marketplace/channels/from-template', ala.token, { slug: 'nope', variables: { name: 'x' } })).status).toBe(404);
  });

  it('org members author their own channel templates', async () => {
    const created = await api<{ item: { id: string; manifest: { channelTemplate: { canvas: unknown; ttlDays: number } }; files: Record<string, string> } }>(
      'POST',
      '/api/marketplace/org-items',
      bob.token,
      {
        kind: 'channel-template',
        name: 'Retro',
        content: '# Retro {{name}}\n\n{{owner}}',
        channelTemplate: { namePattern: 'retro-{{name}}', ttlDays: 3, canvasTitle: 'Retro {{name}}' },
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.item.manifest.channelTemplate).toMatchObject({ ttlDays: 3, canvas: { title: 'Retro {{name}}', entry: 'CANVAS.md' } });
    expect(created.body.item.files['CANVAS.md']).toBe('# Retro {{name}}\n\n{{owner}}');
    const bad = await api('POST', '/api/marketplace/org-items', bob.token, { kind: 'channel-template', name: 'Bad', content: '{{unknown}}', channelTemplate: { namePattern: 'x' } });
    expect(bad.status).toBe(400);
    const patched = await api<{ item: { manifest: { channelTemplate: { ttlDays: number; namePattern: string } } } }>('PATCH', `/api/marketplace/org-items/${created.body.item.id}`, bob.token, {
      channelTemplate: { ttlDays: 5 },
    });
    expect(patched.body.item.manifest.channelTemplate).toMatchObject({ ttlDays: 5, namePattern: 'retro-{{name}}' });
    expect((await api('POST', `/api/marketplace/org-items/${created.body.item.id}/publish`, bob.token, {})).status).toBe(200);
    const list = await api<{ templates: ChannelTemplateView[] }>('GET', '/api/marketplace/channel-templates', bob.token);
    expect(list.body.templates.find((x) => x.slug === 'retro')).toMatchObject({ source: 'org', ttlDays: 5, canvas: { body: '# Retro {{name}}\n\n{{owner}}' } });
  });
});
