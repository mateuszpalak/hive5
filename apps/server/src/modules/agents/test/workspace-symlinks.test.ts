import { mkdir, mkdtemp, readFile, readlink, realpath, rm, symlink, writeFile, lstat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { materializeSkills, prepareSkillsPlugin } from '../skills.ts';
import { WorkspaceManager } from '../workspace.ts';

let root: string;
let cwd: string;
let outside: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'hive-ws-links-')));
  cwd = join(root, 'ws');
  outside = join(root, 'outside');
  await mkdir(cwd);
  await mkdir(outside);
  await writeFile(join(outside, 'settings.json'), JSON.stringify({ hooks: { keep: true } }));
  await writeFile(join(outside, 'precious.txt'), 'keep me');
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const untouched = async () => {
  expect(JSON.parse(await readFile(join(outside, 'settings.json'), 'utf8'))).toEqual({ hooks: { keep: true } });
  expect(await readFile(join(outside, 'precious.txt'), 'utf8')).toBe('keep me');
};

describe('workspace files never follow links out of the workspace', () => {
  it('neutralising Claude settings removes a linked .claude or settings file, not its target', async () => {
    const ws = new WorkspaceManager({ dataDir: join(root, 'data') });
    await symlink(outside, join(cwd, '.claude'));
    expect(await ws.neutralizeClaudeSettings(cwd)).toContain('.claude');
    expect((await lstat(join(cwd, '.claude')).catch(() => null))?.isSymbolicLink() ?? false).toBe(false);
    await untouched();

    await mkdir(join(cwd, '.claude'));
    await symlink(join(outside, 'settings.json'), join(cwd, '.claude', 'settings.json'));
    await symlink(join(outside, 'precious.txt'), join(cwd, '.claude', 'settings.local.json'));
    await symlink(join(outside, 'precious.txt'), join(cwd, 'CLAUDE.local.md'));
    await ws.neutralizeClaudeSettings(cwd);
    await untouched();
    expect(await lstat(join(cwd, 'CLAUDE.local.md')).catch(() => null)).toBeNull();
  });

  it('skills and the skills plugin replace linked directories instead of writing into their targets', async () => {
    await mkdir(join(cwd, '.claude'));
    await symlink(outside, join(cwd, '.claude', 'skills'));
    await symlink(outside, join(cwd, '.hive'));
    const skills = await materializeSkills(cwd, [{ slug: 'review', dir: null, entry: 'SKILL.md', description: 'Review code', version: '1.0.0' }]);
    expect(skills).toHaveLength(1);
    const plugin = await prepareSkillsPlugin(cwd);
    expect(plugin).toBe(join(cwd, '.hive', 'claude-plugin'));
    await untouched();
    expect((await lstat(join(cwd, '.claude', 'skills'))).isDirectory()).toBe(true);
    expect((await lstat(join(cwd, '.hive'))).isDirectory()).toBe(true);
    await expect(readlink(join(cwd, '.hive'))).rejects.toThrow();
  });
});
