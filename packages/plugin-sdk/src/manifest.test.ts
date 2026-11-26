import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { MARKETPLACE_KINDS } from '@hive/contracts';
import { isUpdate, parseDependencyRef, parseManifest, resolveVersion, safeParseManifest } from './manifest.ts';
import { hashPluginDir, IntegrityError, readVerifiedManifest } from './node.ts';

const base = { slug: 'code-reviewer', name: 'Code Reviewer', version: '1.2.0' };

describe('manifest schema', () => {
  it('parses every marketplace kind with defaults', () => {
    const samples: Record<string, unknown> = {
      agent: { ...base, kind: 'agent', agent: { role: 'Reviewer' } },
      skill: { ...base, kind: 'skill' },
      app: { ...base, kind: 'app', app: { settings: [{ key: 'token', label: 'Token', type: 'secret', required: true }] } },
      workflow: { ...base, kind: 'workflow' },
      automation: { ...base, kind: 'automation' },
      guideline: { ...base, kind: 'guideline' },
      provider: { ...base, kind: 'provider', provider: { models: [{ id: 'sonnet', label: 'Sonnet' }] } },
      'channel-template': { ...base, kind: 'channel-template', channelTemplate: { type: 'incident', namePattern: 'inc-{{name}}' } },
    };
    for (const kind of MARKETPLACE_KINDS) {
      const m = parseManifest(samples[kind]);
      expect(m.kind).toBe(kind);
      expect(m.dependencies).toEqual({ skills: [], apps: [], agents: [], guidelines: [] });
    }
    const agent = parseManifest(samples['agent']);
    expect(agent.kind === 'agent' && agent.agent.permissions).toBe('ask_first');
  });

  it.each([
    ['bad semver', { ...base, version: '1.2', kind: 'skill' }],
    ['v-prefixed semver', { ...base, version: 'v1.2.0', kind: 'skill' }],
    ['bad slug', { ...base, slug: 'Code Reviewer', kind: 'skill' }],
    ['bad sha256', { ...base, kind: 'skill', sha256: 'abc' }],
    ['bad dependency', { ...base, kind: 'skill', dependencies: { skills: ['x@not-a-range!'] } }],
    ['unknown kind', { ...base, kind: 'theme' }],
  ])('rejects %s', (_l, input) => {
    expect(safeParseManifest(input).success).toBe(false);
  });

  it('handles dependency refs and versions', () => {
    expect(parseDependencyRef('github@^1.0.0')).toEqual({ slug: 'github', range: '^1.0.0' });
    expect(parseDependencyRef('review-checklist')).toEqual({ slug: 'review-checklist', range: '*' });
    expect(resolveVersion(['1.0.0', '1.4.0', '2.0.0'], '^1.0.0')).toBe('1.4.0');
    expect(isUpdate('1.0.0', '1.0.1')).toBe(true);
    expect(isUpdate('1.0.1', '1.0.0')).toBe(false);
  });
});

describe('content hashing', () => {
  const dirs: string[] = [];
  afterAll(async () => {
    for (const d of dirs) await rm(d, { recursive: true, force: true });
  });

  it('hashes content (not manifest) deterministically and verifies sha256', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hive-sdk-'));
    dirs.push(dir);
    await mkdir(join(dir, 'refs'));
    await writeFile(join(dir, 'SKILL.md'), '# Skill');
    await writeFile(join(dir, 'refs', 'a.md'), 'A');
    const h1 = await hashPluginDir(dir);
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ ...base, kind: 'skill', sha256: h1 }));
    expect(await hashPluginDir(dir)).toBe(h1);
    await expect(readVerifiedManifest(dir)).resolves.toMatchObject({ sha256: h1 });

    await writeFile(join(dir, 'refs', 'a.md'), 'B');
    await expect(readVerifiedManifest(dir)).rejects.toBeInstanceOf(IntegrityError);
  });
});
