import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { KIND_DIRS } from './kinds.ts';
import type { MarketplaceKind } from '@hive/contracts';

/** apps/server/src/modules/marketplace → repo root */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');

/**
 * Temporary catalog + plugins dirs for tests. Created under <repo>/data/test so code plugins can
 * resolve workspace packages (zod, @hive/plugin-sdk) from the repo's node_modules.
 */
export interface Fixture {
  root: string;
  catalogDir: string;
  pluginsDir: string;
  item(kind: MarketplaceKind, slug: string, version: string, manifest?: Record<string, unknown>, files?: Record<string, string>): Promise<string>;
  plugin(slug: string, version: string, manifest: Record<string, unknown>, code: string): Promise<string>;
  cleanup(): Promise<void>;
}

const defaultFiles = (kind: MarketplaceKind, slug: string): Record<string, string> => {
  switch (kind) {
    case 'skill':
      return { 'SKILL.md': `---\nname: ${slug}\ndescription: Skill ${slug} do testów\n---\n\n# ${slug}\n\nTreść.\n` };
    case 'guideline':
      return { 'GUIDELINE.md': `# ${slug}\n\nZasady.\n` };
    case 'agent':
      return { 'AGENT.md': `Jesteś agentem ${slug}.\n` };
    case 'workflow':
      return {
        'workflow.json': JSON.stringify({
          nodes: [
            { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { label: 'Start' } },
            { id: 'end', type: 'end', position: { x: 0, y: 100 }, data: { label: 'Koniec' } },
          ],
          edges: [{ id: 'e1', source: 'start', target: 'end' }],
        }),
      };
    case 'automation':
      return {
        'automation.json': JSON.stringify({
          trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
          actions: [{ kind: 'post_message', channelId: '{{settings.channelId}}', body: 'Dzień dobry' }],
          settings: [{ key: 'channelId', label: 'Kanał', type: 'channel', required: true }],
        }),
      };
    default:
      return {};
  }
};

const kindSection = (kind: MarketplaceKind): Record<string, unknown> => {
  switch (kind) {
    case 'agent':
      return { agent: { role: 'Tester', instructionsFile: 'AGENT.md' } };
    case 'app':
      return { app: {} };
    case 'provider':
      return { provider: {} };
    default:
      return {};
  }
};

export async function createFixture(): Promise<Fixture> {
  const root = resolve(REPO_ROOT, 'data/test', `marketplace-${randomUUID()}`);
  const catalogDir = join(root, 'catalog');
  const pluginsDir = join(root, 'plugins');
  await mkdir(catalogDir, { recursive: true });
  await mkdir(pluginsDir, { recursive: true });
  const writeAll = async (dir: string, files: Record<string, string>) => {
    for (const [p, c] of Object.entries(files)) {
      await mkdir(join(dir, p, '..'), { recursive: true });
      await writeFile(join(dir, p), c);
    }
  };
  return {
    root,
    catalogDir,
    pluginsDir,
    async item(kind, slug, version, manifest = {}, files) {
      const dir = join(catalogDir, KIND_DIRS[kind === 'provider' ? 'app' : kind], slug, version);
      await mkdir(dir, { recursive: true });
      await writeAll(dir, files ?? defaultFiles(kind, slug));
      await writeFile(join(dir, 'manifest.json'), JSON.stringify({ kind, slug, version, name: slug, ...kindSection(kind), ...manifest }));
      return dir;
    },
    async plugin(slug, version, manifest, code) {
      const dir = join(pluginsDir, slug, version);
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'index.ts'), code);
      await writeFile(join(dir, 'manifest.json'), JSON.stringify({ slug, version, name: slug, ...manifest }));
      return dir;
    },
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
