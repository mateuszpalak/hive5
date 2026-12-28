import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { layersOf, proprietaryPaths } from './check-server-image.ts';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

describe('the server image has no proprietary Anthropic software (D178)', () => {
  it('finds the CLI, the SDK, their platform packages and the binary', () => {
    const proprietary = [
      'usr/local/lib/node_modules/@anthropic-ai/claude-code/cli.js',
      'usr/local/bin/claude',
      'app/node_modules/@anthropic-ai/claude-agent-sdk/sdk.mjs',
      'app/node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude',
      'app/node_modules/@anthropic-ai/claude-code-linux-arm64/',
      'root/.local/share/claude/versions/2.0.0/claude',
    ];
    expect(proprietaryPaths(proprietary)).toEqual(proprietary);
  });

  it('accepts our own plugin and the open source SDK', () => {
    expect(proprietaryPaths(['app/plugins/claude/', 'app/plugins/claude/0.1.1/agent-sdk.ts', 'app/node_modules/@anthropic-ai/sdk/index.js', 'app/node_modules/@anthropic-ai/'])).toEqual([]);
  });

  it('reads every layer of a saved image and refuses one without layers', () => {
    expect(layersOf(JSON.stringify([{ Config: 'c', Layers: ['blobs/sha256/a', 'blobs/sha256/b'] }]))).toEqual(['blobs/sha256/a', 'blobs/sha256/b']);
    expect(() => layersOf('[]')).toThrow('no layers');
  });

  it('the server does not depend on the SDK at runtime', () => {
    const server = JSON.parse(read('apps/server/package.json')) as { dependencies: Record<string, string> };
    expect(Object.keys(server.dependencies).filter((name) => name.startsWith('@anthropic-ai/'))).toEqual([]);
    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { dev?: boolean }> };
    const shipped = Object.entries(lock.packages).filter(([path, entry]) => proprietaryPaths([path]).length > 0 && !entry.dev);
    expect(shipped).toEqual([]);
  });

  it('the release checks the image before it signs in to the registry and pushes', () => {
    const release = read('.github/workflows/release.yml');
    const job = release.slice(release.indexOf('\n  server-image:'), release.indexOf('\n  server-image-manifest:'));
    const check = job.indexOf('node scripts/check-server-image.ts');
    expect(check).toBeGreaterThan(0);
    expect(job.indexOf('docker/login-action')).toBeGreaterThan(check);
    expect(job.indexOf('push=true')).toBeGreaterThan(check);
  });
});
