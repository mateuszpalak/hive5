import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveItemFile } from '../src/core/item-path.ts';

describe('resolveItemFile (PLQ-521)', () => {
  let root: string;
  let item: string;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'hive-item-path-')));
    item = join(root, 'catalog', 'skills', 'x', '1.0.0');
    await mkdir(join(item, 'sub'), { recursive: true });
    await writeFile(join(item, 'SKILL.md'), '# x');
    await writeFile(join(item, 'sub', 'flow.json'), '{}');
    await writeFile(join(root, 'secret.txt'), 'not for the item');
    await symlink(join(root, 'secret.txt'), join(item, 'escape.md'));
    await symlink(root, join(item, 'up'));
    await symlink(join(item, 'SKILL.md'), join(item, 'alias.md'));
  });
  afterAll(() => rm(root, { recursive: true, force: true }));

  it('resolves a file and a file in a subdirectory of the item', async () => {
    expect(await resolveItemFile(item, 'SKILL.md')).toEqual({ ok: true, path: join(item, 'SKILL.md') });
    expect(await resolveItemFile(item, 'sub/flow.json')).toEqual({ ok: true, path: join(item, 'sub', 'flow.json') });
  });

  it('allows a symlink that stays inside the item', async () => {
    expect(await resolveItemFile(item, 'alias.md')).toEqual({ ok: true, path: join(item, 'SKILL.md') });
  });

  it.each(['../x', '../../../../secret.txt', 'sub/../../SKILL.md', '/etc/passwd', '/tmp/secret.txt', 'sub\\flow.json', 'SKILL\0.md', ''])('refuses %j as invalid', async (entry) => {
    expect(await resolveItemFile(item, entry)).toEqual({ ok: false, reason: 'invalid' });
  });

  it('refuses a symlink that leaves the item directory', async () => {
    expect(await resolveItemFile(item, 'escape.md')).toEqual({ ok: false, reason: 'outside' });
    expect(await resolveItemFile(item, 'up/secret.txt')).toEqual({ ok: false, reason: 'outside' });
  });

  it('reports a missing file or directory as missing', async () => {
    expect(await resolveItemFile(item, 'nope.md')).toEqual({ ok: false, reason: 'missing' });
    expect(await resolveItemFile(join(root, 'no-such-item'), 'SKILL.md')).toEqual({ ok: false, reason: 'missing' });
  });
});
