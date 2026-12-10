import { mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseManifest } from '@hive/plugin-sdk';
import { hashPluginDir } from '@hive/plugin-sdk/node';
import { CatalogIndex, dependenciesOf, loadCatalog, type CatalogVersion } from './catalog.ts';
import { automationFileSchema, buildSkillMd, parseFrontmatterDoc, toWorkflowGraph, validateSkillMd, workflowFileSchema } from './formats.ts';
import { hashFiles } from './hash.ts';
import { changelogSince, dependentsOf, orphans, planInstall, ResolveError } from './resolver.ts';
import { marketplaceSecretBox, publicSettings, revealSettings } from './secrets.ts';
import { createFixture, type Fixture } from './test-fixtures.ts';
import { matchesQuery } from './service.ts';

function v(kind: string, slug: string, version: string, extra: Record<string, unknown> = {}): CatalogVersion {
  const section = kind === 'agent' ? { agent: { role: 'r' } } : kind === 'app' ? { app: {} } : kind === 'provider' ? { provider: {} } : {};
  const raw = { kind, slug, version, name: slug, ...section, ...extra };
  const manifest = parseManifest(raw);
  return { kind: manifest.kind, slug, version, manifest, raw, dir: `/x/${slug}/${version}`, sha256: '0'.repeat(64), source: 'builtin', codeDir: null };
}

describe('resolver', () => {
  const index = new CatalogIndex([
    v('skill', 'a', '1.0.0'),
    v('skill', 'a', '1.2.0'),
    v('skill', 'a', '2.0.0'),
    v('skill', 'b', '1.0.0', { dependencies: { skills: ['a@^1.0.0'] } }),
    v('app', 'github', '0.1.0'),
    v('provider', 'claude', '1.0.0'),
    v('provider', 'codex', '0.1.0', { provider: { status: 'coming_soon' } }),
    v('agent', 'rev', '1.0.0', { agent: { role: 'r', skills: ['b'], apps: ['github', 'claude'] } }),
    v('agent', 'cyc1', '1.0.0', { dependencies: { agents: ['cyc2'] } }),
    v('agent', 'cyc2', '1.0.0', { dependencies: { agents: ['cyc1'] } }),
    v('agent', 'bad', '1.0.0', { dependencies: { skills: ['missing'] } }),
    v('agent', 'soon', '1.0.0', { dependencies: { apps: ['codex'] } }),
    v('workflow', 'wf', '1.0.0', { dependencies: { agents: ['rev'] } }),
    v('automation', 'auto', '1.0.0', { dependencies: { workflows: ['wf@^1'] } }),
  ]);

  it('orders dependencies first and picks the highest satisfying version', () => {
    const steps = planInstall(index, new Map(), { kind: 'agent', slug: 'rev' });
    expect(steps.map((s) => `${s.kind}:${s.slug}@${s.version}:${s.action}`)).toEqual([
      'skill:a@1.2.0:install',
      'skill:b@1.0.0:install',
      'app:github@0.1.0:install',
      'provider:claude@1.0.0:install',
      'agent:rev@1.0.0:install',
    ]);
    expect(steps.at(-1)?.requiredBy).toBeNull();
    expect(steps[0]?.requiredBy).toEqual({ kind: 'skill', slug: 'b' });
  });

  it('follows automation → workflow (dependencies.workflows extension)', () => {
    const steps = planInstall(index, new Map(), { kind: 'automation', slug: 'auto' });
    expect(steps.map((s) => s.slug)).toEqual(['a', 'b', 'github', 'claude', 'rev', 'wf', 'auto']);
  });

  it('keeps satisfying installed versions and updates too old ones', () => {
    const keep = planInstall(index, new Map([['skill:a', { version: '1.0.0', explicit: true }]]), { kind: 'skill', slug: 'b' });
    expect(keep[0]).toMatchObject({ slug: 'a', action: 'keep', version: '1.0.0' });
    const tooNew = () => planInstall(index, new Map([['skill:a', { version: '2.0.0', explicit: true }]]), { kind: 'skill', slug: 'b' });
    expect(tooNew).toThrow(ResolveError);
    expect(tooNew).toThrow(/older version/);
  });

  it('plans an explicit root version as an update', () => {
    const steps = planInstall(index, new Map([['skill:a', { version: '1.0.0', explicit: true }]]), { kind: 'skill', slug: 'a', version: '2.0.0' });
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({ action: 'update', fromVersion: '1.0.0', version: '2.0.0' });
  });

  it('tolerates cycles and reports missing/unavailable dependencies', () => {
    expect(planInstall(index, new Map(), { kind: 'agent', slug: 'cyc1' }).map((s) => s.slug)).toEqual(['cyc2', 'cyc1']);
    expect(() => planInstall(index, new Map(), { kind: 'agent', slug: 'bad' })).toThrow(/missing.*required by agent "bad"/);
    try {
      planInstall(index, new Map(), { kind: 'agent', slug: 'soon' });
      expect.unreachable();
    } catch (err) {
      expect((err as ResolveError).code).toBe('unavailable');
    }
  });

  it('finds dependents and orphans', () => {
    const installed = [
      { kind: 'skill' as const, slug: 'a', version: '1.2.0', explicit: false },
      { kind: 'skill' as const, slug: 'b', version: '1.0.0', explicit: false },
      { kind: 'agent' as const, slug: 'rev', version: '1.0.0', explicit: true },
    ];
    expect(dependentsOf(index, installed, { kind: 'skill', slug: 'a' }).map((i) => i.slug)).toEqual(['b']);
    expect(orphans(index, installed)).toEqual([]);
    expect(
      orphans(index, installed.slice(0, 2))
        .map((i) => i.slug)
        .sort(),
    ).toEqual(['a', 'b']);
  });

  it('merges agent skills/apps with explicit dependency ranges', () => {
    const deps = dependenciesOf(v('agent', 'x', '1.0.0', { agent: { role: 'r', skills: ['a'] }, dependencies: { skills: ['a@^1.2.0'] } }));
    expect(deps).toEqual([{ kind: 'skill', slug: 'a', range: '^1.2.0', field: 'skills' }]);
  });

  it('lists changelog entries newer than the installed version', () => {
    const latest = v('skill', 'c', '1.2.0', {
      changelog: [
        { version: '1.0.0', notes: 'a' },
        { version: '1.2.0', notes: 'c' },
        { version: '1.1.0', notes: 'b' },
      ],
    });
    expect(changelogSince(latest, '1.0.0').map((c) => c.version)).toEqual(['1.2.0', '1.1.0']);
    expect(changelogSince(latest, null)).toHaveLength(3);
  });

  it('matches search queries without diacritics', () => {
    const item = v('skill', 'z', '1.0.0', { name: 'Przegląd bezpieczeństwa', tags: ['owasp'] });
    expect(matchesQuery(item, 'przeglad')).toBe(true);
    expect(matchesQuery(item, 'OWASP bezpiecz')).toBe(true);
    expect(matchesQuery(item, 'python')).toBe(false);
  });
});

describe('formats', () => {
  const wf = {
    nodes: [
      { id: 's', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start' } },
      { id: 'a', type: 'agent', position: { x: 0, y: 1 }, data: { label: 'Plan', agentSlug: 'tech-planner', instruction: 'Zaplanuj {{task.title}}' } },
      { id: 'g', type: 'approval', position: { x: 0, y: 2 }, data: { label: 'Approval', approvers: 'project_admins', criteria: 'OK' } },
      { id: 'e', type: 'end', position: { x: 0, y: 3 }, data: { label: 'Koniec' } },
    ],
    edges: [
      { id: '1', source: 's', target: 'a' },
      { id: '2', source: 'a', target: 'g' },
      { id: '3', source: 'g', target: 'e', condition: 'approved' },
      { id: '4', source: 'g', target: 'a', condition: 'rejected' },
    ],
  };

  it('validates workflow graphs and converts them to the contracts graph', () => {
    const parsed = workflowFileSchema.parse(wf);
    const graph = toWorkflowGraph(parsed);
    expect(graph.nodes[1]).toEqual({
      id: 'a',
      kind: 'agent',
      label: 'Plan',
      position: { x: 0, y: 1 },
      config: { agentSlug: 'tech-planner', instruction: 'Zaplanuj {{task.title}}', workspace: 'none' },
    });
    expect(graph.edges[2]).toEqual({ id: '3', source: 'g', target: 'e', condition: 'approved' });
  });

  it('rejects broken graphs', () => {
    const unreachable = { ...wf, edges: wf.edges.filter((e) => e.id !== '1') };
    expect(workflowFileSchema.safeParse(unreachable).success).toBe(false);
    const badGate = { ...wf, edges: [...wf.edges.slice(0, 2), { id: '3', source: 'g', target: 'e', condition: 'maybe' }] };
    expect(workflowFileSchema.safeParse(badGate).success).toBe(false);
    const twoStarts = { ...wf, nodes: [...wf.nodes, { id: 's2', type: 'start', position: { x: 0, y: 0 }, data: { label: 'S2' } }] };
    expect(workflowFileSchema.safeParse(twoStarts).success).toBe(false);
  });

  it('validates automations and their settings references', () => {
    const ok = {
      trigger: { kind: 'webhook', source: 'sentry', event: 'issue.created' },
      actions: [{ kind: 'create_task', projectId: '{{settings.projectId}}', title: 'Error' }],
      settings: [{ key: 'projectId', label: 'Projekt', type: 'project', required: true }],
    };
    expect(automationFileSchema.safeParse(ok).success).toBe(true);
    expect(automationFileSchema.safeParse({ ...ok, settings: [] }).success).toBe(false);
    expect(automationFileSchema.safeParse({ ...ok, trigger: { kind: 'schedule', cron: 'x' } }).success).toBe(false);
  });

  it('parses and composes SKILL.md frontmatter', () => {
    const md = buildSkillMd('my-skill', 'Description: with a colon', '# Title\n\nBody', [['allowed-tools', 'Read, Grep']]);
    expect(md).toBe('---\nname: my-skill\ndescription: "Description: with a colon"\nallowed-tools: Read, Grep\n---\n\n# Title\n\nBody');
    const doc = parseFrontmatterDoc(md);
    expect(doc.frontmatter).toEqual([
      ['name', 'my-skill'],
      ['description', 'Description: with a colon'],
      ['allowed-tools', 'Read, Grep'],
    ]);
    expect(doc.body).toBe('# Title\n\nBody');
    expect(validateSkillMd(md, 'my-skill').ok).toBe(true);
    expect(validateSkillMd(md, 'other').ok).toBe(false);
    expect(validateSkillMd('# bez frontmatter', 'my-skill').ok).toBe(false);
  });
});

describe('hash & secrets', () => {
  let fx: Fixture;
  afterAll(() => fx?.cleanup());

  it('hashFiles equals hashPluginDir of the materialized directory', async () => {
    fx = await createFixture();
    const dir = join(fx.root, 'h');
    await mkdir(join(dir, 'sub'), { recursive: true });
    const files = { 'SKILL.md': 'abc', 'sub/x.txt': 'ąę' };
    for (const [p, c] of Object.entries(files)) await writeFile(join(dir, p), c);
    await writeFile(join(dir, 'manifest.json'), '{}');
    expect(hashFiles({ ...files, 'manifest.json': '{"x":1}' })).toBe(await hashPluginDir(dir));
  });

  it('encrypts secrets and hides them from public settings', () => {
    const box = marketplaceSecretBox('a'.repeat(40));
    const enc = box.encrypt('tajne');
    expect(enc.$enc).not.toContain('tajne');
    expect(box.decrypt(enc)).toBe('tajne');
    const stored = { token: enc, owner: 'acme' };
    expect(publicSettings(stored)).toEqual({ settings: { owner: 'acme' }, secretsSet: ['token'] });
    expect(revealSettings(box, stored)).toEqual({ token: 'tajne', owner: 'acme' });
    const errors: string[] = [];
    expect(revealSettings(marketplaceSecretBox('b'.repeat(40)), stored, (k) => errors.push(k))).toEqual({ owner: 'acme' });
    expect(errors).toEqual(['token']);
  });
});

describe('stored marketplace secrets', () => {
  it('decrypts a setting stored by the pre-PLQ-649 code', () => {
    const stored = { token: { $enc: 'v1.mCRSfoS2afPZNBYt.JD2PPDwWrkGiLKM6BnWasg.GW38EtDUF91XVBL5xy7iGBZT8bVnXw' } };
    expect(revealSettings(marketplaceSecretBox('stored-ciphertext-fixture-secret-0123456789'), stored)).toEqual({ token: 'ghp_marketplace-secret' });
  });
});

describe('catalog loader', () => {
  let fx: Fixture;
  afterAll(() => fx?.cleanup());

  it('loads items, prefers plugin code over listings and reports invalid versions', async () => {
    fx = await createFixture();
    await fx.item('skill', 'ok', '1.0.0');
    await fx.item('skill', 'bad-name', '1.0.0', {}, { 'SKILL.md': '---\nname: other\ndescription: x\n---\nbody' });
    await fx.item('skill', 'mismatch', '1.0.0', { version: '2.0.0' });
    await fx.item('app', 'github', '0.0.1', { kind: 'app' });
    await fx.item('app', 'later', '0.1.0', { kind: 'provider', provider: { status: 'coming_soon' } });
    await fx.plugin('github', '1.0.0', { kind: 'app', app: {} }, 'export default {}');
    await fx.item('workflow', 'broken', '1.0.0', {}, { 'workflow.json': '{"nodes":[],"edges":[]}' });
    const { index, errors } = await loadCatalog({ catalogDir: fx.catalogDir, pluginsDir: fx.pluginsDir });
    expect(
      index
        .latestAll()
        .map((x) => `${x.kind}:${x.slug}@${x.version}`)
        .sort(),
    ).toEqual(['app:github@1.0.0', 'provider:later@0.1.0', 'skill:ok@1.0.0']);
    expect(index.versions('app', 'github').map((x) => x.version)).toEqual(['1.0.0']);
    expect(index.latest('app', 'github')?.codeDir).toContain('plugins');
    expect(errors.map((e) => e.dir.split('/').slice(-2)[0]).sort()).toEqual(['bad-name', 'broken', 'mismatch']);
  });

  it('skips versions whose entry leaves the item directory and keeps subdirectory entries (PLQ-521)', async () => {
    const local = await createFixture();
    try {
      await local.item('guideline', 'nested', '1.0.0', { guideline: { entry: 'docs/GUIDELINE.md' } }, { 'docs/GUIDELINE.md': '# nested\n' });
      await local.item('guideline', 'dotdot', '1.0.0', { guideline: { entry: '../GUIDELINE.md' } });
      await local.item('guideline', 'absolute', '1.0.0', { guideline: { entry: '/etc/hostname' } });
      await local.item('guideline', 'backslash', '1.0.0', { guideline: { entry: 'docs\\GUIDELINE.md' } });
      await writeFile(join(local.root, 'outside.md'), '# not part of the item\n');
      const linked = await local.item('guideline', 'linked', '1.0.0', {}, {});
      await symlink(join(local.root, 'outside.md'), join(linked, 'GUIDELINE.md'));
      const { index, errors } = await loadCatalog({ catalogDir: local.catalogDir, pluginsDir: local.pluginsDir });
      expect(index.latestAll().map((x) => x.slug)).toEqual(['nested']);
      expect(errors.map((e) => e.dir.split('/').slice(-2)[0]).sort()).toEqual(['absolute', 'backslash', 'dotdot', 'linked']);
      expect(errors.find((e) => e.dir.includes('/linked/'))?.error).toMatch(/not a file inside the item directory \(outside\)/);
    } finally {
      await local.cleanup();
    }
  });
});
