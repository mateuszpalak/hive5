import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { automationFileSchema, toWorkflowGraph, workflowFileSchema } from '../src/modules/marketplace/formats.ts';
import { hasErrors, normalizeGraph, validateGraph } from '../src/modules/workflows/graph.ts';
import { fromCatalogFile, type CatalogAutomationFile } from '../src/modules/automations/catalog-bridge.ts';
import { automationInputSchema } from '../src/modules/automations/schemas.ts';

/**
 * Cross-module contract: what the marketplace accepts in catalog/ must be exactly what the
 * workflows engine and the automations module run.
 */
const CATALOG = resolve(import.meta.dirname, '../../../catalog');

function files(kind: string, file: string): { slug: string; version: string; raw: unknown }[] {
  const dir = join(CATALOG, kind);
  if (!existsSync(dir)) return [];
  const out: { slug: string; version: string; raw: unknown }[] = [];
  for (const slug of readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)) {
    for (const version of readdirSync(join(dir, slug))) {
      const path = join(dir, slug, version, file);
      if (existsSync(path)) out.push({ slug, version, raw: JSON.parse(readFileSync(path, 'utf8')) });
    }
  }
  return out;
}

describe('catalog workflow.json ↔ workflows engine', () => {
  const workflows = files('workflows', 'workflow.json');

  it('has the starter workflows', () => {
    expect(workflows.map((w) => w.slug).sort()).toEqual(expect.arrayContaining(['bugfix-sentry', 'code-review-pr', 'feature-delivery']));
  });

  it.each(workflows.map((w) => [`${w.slug}@${w.version}`, w] as const))('%s converts identically and validates', (_name, w) => {
    const file = workflowFileSchema.parse(w.raw);
    const viaMarketplace = toWorkflowGraph(file);
    const viaEngine = normalizeGraph(w.raw);
    // the engine's normalizer and the marketplace converter must agree node by node
    expect(viaEngine.nodes.map((n) => [n.id, n.kind, n.label])).toEqual(viaMarketplace.nodes.map((n) => [n.id, n.kind, n.label]));
    expect(viaEngine.edges.map((e) => [e.source, e.target, e.condition ?? ''])).toEqual(viaMarketplace.edges.map((e) => [e.source, e.target, e.condition ?? '']));
    const issues = validateGraph(normalizeGraph(viaMarketplace));
    expect(hasErrors(issues), JSON.stringify(issues)).toBe(false);
  });
});

describe('catalog automation.json ↔ automations module', () => {
  const automations = files('automations', 'automation.json');

  it.each(automations.map((a) => [`${a.slug}@${a.version}`, a] as const))('%s is accepted by both modules', (_name, a) => {
    const parsed = automationFileSchema.safeParse(a.raw);
    expect(parsed.success, JSON.stringify(parsed.error?.issues)).toBe(true);
    const file = a.raw as CatalogAutomationFile;
    const settings = Object.fromEntries(
      (file.settings ?? []).map((s) => [s.key, /channel/i.test(s.key) ? '22222222-2222-4222-8222-222222222222' : /project/i.test(s.key) ? '11111111-1111-4111-8111-111111111111' : (s.default ?? 'x')]),
    );
    const { input, missing } = fromCatalogFile(file, settings, { name: a.slug, description: '', slug: a.slug });
    expect(missing).toEqual([]);
    // every catalog action kind is understood (none silently dropped)
    expect(input.actions.length).toBe(file.actions.length);
    expect(automationInputSchema.safeParse(input).success).toBe(true);
  });
});

describe('code plugins', () => {
  const PLUGINS = resolve(import.meta.dirname, '../../../plugins');
  const versions = readdirSync(PLUGINS, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .flatMap((d) =>
      readdirSync(join(PLUGINS, d.name))
        .filter((v) => existsSync(join(PLUGINS, d.name, v, 'manifest.json')))
        .map((v) => join(PLUGINS, d.name, v)),
    );

  it.each(versions)('%s has a pinned, matching sha256 (immutable versions)', async (dir) => {
    const { hashPluginDir } = await import('@hive/plugin-sdk/node');
    const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { sha256?: string };
    expect(manifest.sha256, 'run hashPluginDir and pin manifest.sha256').toBe(await hashPluginDir(dir));
  });
});
