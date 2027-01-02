import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadCatalog } from './catalog.ts';
import { automationFileSchema, automationRefs, toWorkflowGraph, workflowAgentSlugs, workflowAppSlugs, workflowFileSchema } from './formats.ts';
import { dependenciesOf } from './catalog.ts';
import { isInstallable, planInstall } from './resolver.ts';
import { PERMANENT_ITEMS } from '@hive/contracts';
import { REPO_ROOT } from './test-fixtures.ts';

describe('starter catalog', async () => {
  const catalogDir = resolve(REPO_ROOT, 'catalog');
  const { index, errors } = await loadCatalog({ catalogDir, pluginsDir: resolve(REPO_ROOT, 'plugins') });
  const items = index.latestAll();
  const slugs = (kind: string) =>
    items
      .filter((i) => i.kind === kind)
      .map((i) => i.slug)
      .sort();

  it('loads without errors in catalog/', () => {
    expect(errors.filter((e) => e.dir.startsWith(catalogDir))).toEqual([]);
  });

  it('contains the starter content from PLAN §6', () => {
    expect(slugs('agent')).toEqual(expect.arrayContaining(['code-reviewer', 'product-discovery', 'tech-planner', 'implementer', 'qa-tester', 'bug-triager']));
    expect(slugs('skill')).toEqual(expect.arrayContaining(['review-checklist', 'security-review']));
    expect(slugs('guideline')).toEqual(['git-pr', 'go', 'python', 'ruby', 'rust', 'typescript']);
    expect(slugs('workflow')).toEqual(['bugfix-sentry', 'code-review-pr', 'feature-delivery']);
    expect(slugs('automation')).toEqual(['daily-digest', 'hive5-health-check', 'pr-code-review', 'sentry-bugfix']);
    expect(index.latest('provider', 'codex')).toMatchObject({ version: '0.1.0', manifest: { provider: { status: 'experimental' } } });
    expect(index.latest('provider', 'codex')?.codeDir).toBeTruthy();
  });

  it('every agent skill exists and Code Reviewer needs review-checklist, security-review and github', () => {
    for (const a of items.filter((i) => i.kind === 'agent')) {
      const deps = dependenciesOf(a);
      for (const d of deps.filter((x) => x.kind === 'skill')) expect(index.has('skill', d.slug), `${a.slug} → ${d.slug}`).toBe(true);
    }
    const cr = dependenciesOf(index.latest('agent', 'code-reviewer')!)
      .map((d) => `${d.kind}:${d.slug}`)
      .sort();
    expect(cr).toEqual(['app:github', 'skill:review-checklist', 'skill:security-review']);
  });

  it('workflows and automations declare every agent/app/workflow they reference', async () => {
    for (const w of items.filter((i) => i.kind === 'workflow')) {
      const file = workflowFileSchema.parse(JSON.parse(await readFile(join(w.dir, 'workflow.json'), 'utf8')));
      const deps = dependenciesOf(w);
      for (const a of workflowAgentSlugs(file))
        expect(
          deps.some((d) => d.kind === 'agent' && d.slug === a),
          `${w.slug} → agent ${a}`,
        ).toBe(true);
      for (const a of workflowAppSlugs(file))
        expect(
          deps.some((d) => d.kind === 'app' && d.slug === a),
          `${w.slug} → app ${a}`,
        ).toBe(true);
      expect(file.nodes.filter((n) => n.type === 'approval').length, `${w.slug} has a gate`).toBeGreaterThan(0);
    }
    for (const a of items.filter((i) => i.kind === 'automation')) {
      const file = automationFileSchema.parse(JSON.parse(await readFile(join(a.dir, 'automation.json'), 'utf8')));
      const deps = dependenciesOf(a);
      const refs = automationRefs(file);
      for (const x of refs.agents)
        expect(
          deps.some((d) => d.kind === 'agent' && d.slug === x),
          `${a.slug} → agent ${x}`,
        ).toBe(true);
      for (const x of refs.workflows)
        expect(
          deps.some((d) => d.kind === 'workflow' && d.slug === x),
          `${a.slug} → workflow ${x}`,
        ).toBe(true);
      for (const x of refs.apps)
        expect(
          deps.some((d) => d.kind === 'app' && d.slug === x),
          `${a.slug} → app ${x}`,
        ).toBe(true);
    }
  });

  it('feature delivery has the gates in the order of PLAN §6', async () => {
    const w = index.latest('workflow', 'feature-delivery')!;
    const file = workflowFileSchema.parse(JSON.parse(await readFile(join(w.dir, 'workflow.json'), 'utf8')));
    const path: string[] = [];
    let id = 'start';
    for (let i = 0; i < 50 && id; i++) {
      const node = file.nodes.find((n) => n.id === id)!;
      path.push(node.type === 'agent' ? `agent:${node.data.agentSlug}` : node.type);
      const out = file.edges.filter((e) => e.source === id);
      id = (out.find((e) => e.condition === undefined || e.condition === 'approved' || e.condition === 'true') ?? out[0])?.target ?? '';
      if (node.type === 'end') break;
    }
    expect(path).toEqual([
      'start',
      'agent:product-discovery',
      'approval',
      'agent:tech-planner',
      'approval',
      'agent:implementer',
      'agent:code-reviewer',
      'condition',
      'agent:qa-tester',
      'condition',
      'approval',
      'human_task',
      'end',
    ]);
  });

  it('feature delivery follows the criteria of the PRD from QA to the release gate, the released 0.1.0 does not (D185)', async () => {
    const nodesOf = async (version: string) => {
      const file = join(catalogDir, 'workflows', 'feature-delivery', version, 'workflow.json');
      const graph = toWorkflowGraph(workflowFileSchema.parse(JSON.parse(await readFile(file, 'utf8'))));
      return graph.nodes.filter((n) => n.config['evidence']).map((n) => [n.id, n.config['evidence']]);
    };
    expect(await nodesOf('0.1.1')).toEqual([
      ['tests', { criteria: 'prd' }],
      ['gate_release', { criteria: 'prd' }],
    ]);
    expect(await nodesOf('0.1.0')).toEqual([]);
  });

  it('the PRD and the plan name the project goal, and the released workflow takes the new agents (D240)', async () => {
    const read = (kind: 'agent' | 'skill', slug: string, file: string) => readFile(join(index.latest(kind, slug)!.dir, file), 'utf8');
    for (const text of [await read('skill', 'prd-writing', 'SKILL.md'), await read('agent', 'product-discovery', 'AGENT.md'), await read('agent', 'tech-planner', 'AGENT.md')]) {
      expect(text).toContain('Project goals');
      expect(text).toContain('supports no goal');
    }
    const before = ['agent:product-discovery', 'agent:tech-planner', 'skill:product-discovery', 'skill:technical-planning'].map((key) => [key, { version: '0.1.0', explicit: true }] as const);
    const installed = new Map([...before, ['skill:prd-writing', { version: '0.1.1', explicit: false }]]);
    const updated = planInstall(index, installed, { kind: 'agent', slug: 'product-discovery', version: '0.1.1' });
    expect(updated.find((s) => s.slug === 'prd-writing')).toMatchObject({ action: 'update', version: '0.1.2' });
    const fresh = planInstall(index, new Map(), { kind: 'workflow', slug: 'feature-delivery', version: '0.1.0' });
    expect(fresh.filter((s) => ['product-discovery', 'tech-planner', 'prd-writing'].includes(s.slug) && s.version === '0.1.0')).toEqual([
      expect.objectContaining({ kind: 'skill', slug: 'product-discovery' }),
    ]);
  });

  it('every installable item resolves its dependencies (plugins present)', () => {
    for (const item of items.filter(isInstallable)) {
      const deps = dependenciesOf(item);
      const needsMissingPlugin = deps.some((d) => d.kind === 'app' && !index.has('app', d.slug) && !index.has('provider', d.slug));
      if (needsMissingPlugin) continue;
      expect(() => planInstall(index, new Map(), { kind: item.kind, slug: item.slug }), `${item.kind}:${item.slug}`).not.toThrow();
    }
  });

  it('every item installs next to the newest built-in items, which update themselves (D107)', () => {
    const builtIn = new Map(PERMANENT_ITEMS.map((p) => [`${p.kind}:${p.slug}`, { version: index.latest(p.kind, p.slug)!.version, explicit: true }]));
    for (const item of items) {
      if (!isInstallable(item) || builtIn.has(`${item.kind}:${item.slug}`)) continue;
      if (!dependenciesOf(item).some((d) => builtIn.has(`${d.kind}:${d.slug}`))) continue;
      expect(() => planInstall(index, builtIn, { kind: item.kind, slug: item.slug }), `${item.kind}:${item.slug}`).not.toThrow();
    }
  });
});
