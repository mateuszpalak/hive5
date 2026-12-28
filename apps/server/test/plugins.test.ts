import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../src/core/logger.ts';
import { pinPlugin } from './pin-plugin.ts';
import { PluginRegistry } from '../src/core/plugins.ts';

const sdk = join(import.meta.dirname, '../../../packages/plugin-sdk/src/index.ts');

async function writeProvider(root: string, version: string, label: string) {
  const dir = join(root, 'plugins', 'fake', version);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'manifest.json'), JSON.stringify({ kind: 'provider', slug: 'fake', name: 'Fake', version, provider: { models: [{ id: 'm', label }] } }));
  await writeFile(
    join(dir, 'index.ts'),
    `import { defineProviderPlugin } from ${JSON.stringify(sdk)};
let disposed = 0;
export default defineProviderPlugin((host) => ({
  id: 'fake', name: 'Fake ${version}', models: [{ id: 'm', label: ${JSON.stringify(label)} }],
  login: { start: async () => ({ loginId: 'l', url: host.baseUrl, expiresAt: '' }), complete: async () => ({ provider: 'fake', connected: true, checkedAt: '' }) },
  status: async () => ({ provider: 'fake', connected: false, checkedAt: '' }),
  logout: async () => {},
  limits: async () => ({ provider: 'fake', windows: [], fetchedAt: '', stale: false }),
  createSession: async () => { throw new Error('n/a'); },
  dispose: async () => { (globalThis as any).__fakeDisposed = ((globalThis as any).__fakeDisposed ?? 0) + 1; },
}));
`,
  );
  await pinPlugin(dir);
  return dir;
}

describe('PluginRegistry', () => {
  let root: string;
  let registry: PluginRegistry;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-plugins-'));
    await writeProvider(root, '1.0.0', 'v1');
    await mkdir(join(root, 'plugins', 'broken', '0.1.0'), { recursive: true });
    await writeFile(join(root, 'plugins', 'broken', '0.1.0', 'manifest.json'), '{"kind":"provider"}');
    registry = new PluginRegistry({ pluginsDir: join(root, 'plugins'), dataDir: join(root, 'data'), baseUrl: 'http://x', log: createLogger({ level: 'silent' }) });
  });
  afterAll(async () => {
    await registry.close();
    await rm(root, { recursive: true, force: true });
  });

  it('scans versioned dirs and skips invalid manifests', async () => {
    const found = await registry.scan();
    expect(found.map((p) => `${p.slug}@${p.version}`)).toEqual(['fake@1.0.0']);
  });

  it('loads a provider and hot-swaps to a new version without restart', async () => {
    const v1 = await registry.getProvider('fake');
    expect(v1.name).toBe('Fake 1.0.0');
    expect(await registry.getProvider('fake')).toBe(v1);

    await writeProvider(root, '1.1.0', 'v2');
    await registry.activate('fake', '1.1.0');
    const v2 = await registry.getProvider('fake');
    expect(v2.name).toBe('Fake 1.1.0');
    expect(v2.models[0]!.label).toBe('v2');
    expect((globalThis as { __fakeDisposed?: number }).__fakeDisposed).toBe(1);
    expect(registry.activeVersion('fake')).toBe('1.1.0');
  });

  it('uses the newest version when the installed one needs a package this server does not have (D178)', async () => {
    const base = await mkdtemp(join(tmpdir(), 'hive-plugins-fallback-'));
    const installed = await writeProvider(base, '1.0.0', 'v1');
    const entry = join(installed, 'index.ts');
    await writeFile(entry, `import 'hive-package-that-is-not-installed';\n${await readFile(entry, 'utf8')}`);
    await pinPlugin(installed);
    await writeProvider(base, '1.1.0', 'v2');
    const plugins = new PluginRegistry({ pluginsDir: join(base, 'plugins'), dataDir: join(base, 'data'), baseUrl: 'http://x', log: createLogger({ level: 'silent' }) });
    await expect(plugins.activate('fake', '1.0.0')).rejects.toThrow('hive-package-that-is-not-installed');
    expect(plugins.activeVersion('fake')).toBe('1.1.0');
    expect((await plugins.getProvider('fake')).name).toBe('Fake 1.1.0');
    await plugins.close();
    await rm(base, { recursive: true, force: true });
  });

  it('refuses code it cannot verify: no sha256, a bundled node_modules, a hidden file, a link', async () => {
    const versionsAfterScan = async () => (await registry.scan()).map((p) => p.version);
    const dir = await writeProvider(root, '2.0.0', 'v3');
    expect(await versionsAfterScan()).toContain('2.0.0');

    for (const extra of ['node_modules', '.hidden']) {
      await mkdir(join(dir, extra));
      expect(await versionsAfterScan(), extra).not.toContain('2.0.0');
      await rm(join(dir, extra), { recursive: true });
    }
    await symlink(join(root, 'plugins', 'fake', '1.0.0', 'index.ts'), join(dir, 'linked.ts'));
    expect(await versionsAfterScan()).not.toContain('2.0.0');
    await rm(join(dir, 'linked.ts'));
    expect(await versionsAfterScan()).toContain('2.0.0');

    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')) as { sha256?: string };
    delete manifest.sha256;
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest));
    expect(await versionsAfterScan()).not.toContain('2.0.0');
    await rm(dir, { recursive: true });
  });

  it('checks the files again when it loads them, also when the manifest was changed with them', async () => {
    const dir = await writeProvider(root, '3.0.0', 'v4');
    await registry.scan();
    await writeFile(join(dir, 'index.ts'), 'globalThis.__changedPluginRan = true;');
    await expect(registry.load('fake', '3.0.0')).rejects.toThrow(/SHA-256 mismatch/);
    await pinPlugin(dir);
    await expect(registry.load('fake', '3.0.0')).rejects.toThrow(/SHA-256 mismatch/);
    expect((globalThis as { __changedPluginRan?: boolean }).__changedPluginRan).toBeUndefined();
  });

  it('throws for unknown plugins', async () => {
    await expect(registry.load('nope')).rejects.toThrow(/is not available/);
  });
});
