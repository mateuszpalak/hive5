import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path: string) => readFileSync(join(repo, path), 'utf8');
const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map((match) => match[1] ?? '');

const PINNED = /^[a-z0-9./-]+:[\w.-]+@sha256:[0-9a-f]{64}$/;
const BUILT_BY_THIS_REPOSITORY = /^(hive-server:latest|ghcr\.io\/mateuszpalak\/hive5-server:.+)$/;

describe('container images are pinned by digest', () => {
  it('every base image of the server image', () => {
    const bases = matches(read('apps/server/Dockerfile'), /^FROM (\S+)/gm);
    expect(bases.length).toBeGreaterThan(0);
    expect(bases.filter((image) => !PINNED.test(image))).toEqual([]);
    expect(new Set(bases).size, 'all stages use the same base').toBe(1);
  });

  it.each(['docker-compose.yml', 'deploy/compose.yml'])('every third-party image in %s', (path) => {
    const images = matches(read(path), /^\s+image: (\S+)$/gm).filter((image) => !BUILT_BY_THIS_REPOSITORY.test(image));
    expect(images.length).toBeGreaterThan(0);
    expect(images.filter((image) => !PINNED.test(image))).toEqual([]);
  });

  it('the server image installs no package manager globals (D146)', () => {
    expect(read('apps/server/Dockerfile')).not.toMatch(/npm (install|i) (-g|--global)/);
  });
});
