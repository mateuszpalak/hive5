import { describe, expect, it } from 'vitest';
import { decideToolPermission, matchesPermissionRule, permissionStop, proposePermissionRules, type PermissionEnv, type PermissionRuleSpec, type PermissionToolCall } from './permission-rules.ts';
import { matchStopRule } from './stop-rules.ts';
import { usableWorkingDirectory } from './working-directory.ts';

const REPO = '/home/ala/code/shop';
const env = (cwd: string | null): PermissionEnv => ({ cwd, repoId: 'repo-shop' });
const rule: PermissionRuleSpec = { kind: 'edit_path', pattern: 'src/**', repoId: 'repo-shop' };
const edit = (file_path: string): PermissionToolCall => ({ kind: 'tool', tool: 'Edit', input: { file_path } });
const patch = (tool: string, changes: { path: string; kind: string }[]): PermissionToolCall => ({
  kind: 'tool',
  tool,
  input: { file_path: changes[0]?.path ?? '', files: changes.map((c) => c.path), changes },
});
const stopOf = (command: string, cwd: string | null) => matchStopRule({ kind: 'tool', tool: 'Bash', input: { command } }, env(cwd))?.id ?? null;

describe('usableWorkingDirectory', () => {
  it.each([REPO, '/Users/ala/shop', '/srv/shop', '/home/ala/.hive5/worktrees/run-1', '/private/var/folders/x', '/Volumes/Work/shop'])('accepts %s', (cwd) => {
    expect(usableWorkingDirectory(cwd)).toBe(cwd);
    expect(usableWorkingDirectory(`${cwd}/`)).toBe(cwd);
  });

  it.each([
    null,
    '',
    '/',
    '//',
    '/home',
    '/repo',
    '/home/ala',
    '/home/ala/',
    '/Users/ala',
    '/var/home/ala',
    '/private/var',
    '/mnt/c',
    '/Volumes/Work',
    '/home/ala/../..',
    '/home/ala/./shop',
    '/home/ala//shop',
    '/home/ala/shop//',
    'code/shop',
    '~/code/shop',
    'C:\\code\\shop',
    'C:/code/shop',
    '\\\\?\\C:\\code\\shop',
    '/home/ala/co\\de',
    '/home/ala/shop\n/x',
    '/home/ala/shop\0',
    'device:00000000-0000-4000-8000-000000000001:/home/ala/shop',
  ])('refuses %j', (cwd) => {
    expect(usableWorkingDirectory(cwd)).toBeNull();
  });
});

describe('file rules against the directory a device reports', () => {
  it('match the same repository path in any checkout', () => {
    for (const cwd of [REPO, `${REPO}/`, '/Users/ala/shop', '/home/jan/.hive5/worktrees/run-2']) {
      expect(matchesPermissionRule(rule, edit(`${cwd.replace(/\/$/, '')}/src/billing/pay.ts`), env(cwd)), cwd).toBe(true);
    }
  });

  it.each([
    [`${REPO}/../shop-evil/src/a.ts`, REPO],
    [`${REPO}-evil/src/a.ts`, REPO],
    [`${REPO}/src/../../other/src/a.ts`, REPO],
    ['/Users/ala/shop/src/a.ts', REPO],
    ['/home/ala/.hive5/worktrees/run-2/src/a.ts', '/home/ala/.hive5/worktrees/run-1'],
    ['/private/var/folders/x/shop/src/a.ts', '/var/folders/x/shop'],
    ['/HOME/ala/code/shop/src/a.ts', REPO],
    ['/src/a.ts', '/'],
    ['/home/ala/src/a.ts', '/home/ala'],
    ['C:\\code\\shop\\src\\a.ts', 'C:\\code\\shop'],
    ['C:/code/shop/src/a.ts', 'C:/code/shop'],
    [`${REPO}/src/a.ts`, null],
    ['src/a.ts', null],
    [REPO, REPO],
  ])('ask about %s from %s', (path, cwd) => {
    expect(matchesPermissionRule(rule, edit(path), env(cwd))).toBe(false);
    expect(decideToolPermission(edit(path), [rule], env(cwd), { autonomy: 'full' })).toMatchObject({ action: 'ask', reason: 'stop' });
    expect(proposePermissionRules(edit(path), env(cwd)).ok).toBe(false);
  });
});

describe('a change that touches several files', () => {
  const write: PermissionRuleSpec = { ...rule, kind: 'write_path' };
  const added = (...paths: string[]) =>
    patch(
      'Write',
      paths.map((path) => ({ path, kind: 'add' })),
    );

  it('matches only when every file matches', () => {
    expect(matchesPermissionRule(write, added(`${REPO}/src/a.ts`, `${REPO}/src/b.ts`), env(REPO))).toBe(true);
    expect(matchesPermissionRule(write, added(`${REPO}/src/a.ts`, `${REPO}/lib/b.ts`), env(REPO))).toBe(false);
    for (const other of ['/etc/hosts', `${REPO}/.env`, '']) {
      expect(decideToolPermission(added(`${REPO}/src/a.ts`, other), [write], env(REPO), { autonomy: 'full' }), other).toMatchObject({ action: 'ask', reason: 'stop' });
    }
  });

  it('offers a rule for one file and none for several', () => {
    expect(proposePermissionRules(added(`${REPO}/src/a.ts`), env(REPO))).toMatchObject({ ok: true, proposals: [{ pattern: 'src/a.ts' }, { pattern: 'src/**' }] });
    expect(proposePermissionRules(added(`${REPO}/src/a.ts`, `${REPO}/src/b.ts`), env(REPO))).toMatchObject({ ok: false, reason: expect.stringContaining('several files') });
  });

  it('asks when the patch does more than add files, or does not describe itself', () => {
    for (const kind of ['update', 'delete', '']) {
      expect(permissionStop(patch('Edit', [{ path: `${REPO}/src/a.ts`, kind }]), env(REPO)), kind).toMatch(/patch/);
    }
    for (const extra of [{ files: 'x' }, { changes: {} }, { files: [`${REPO}/src/a.ts`] }, { changes: [null] }]) {
      expect(matchesPermissionRule(rule, { kind: 'tool', tool: 'Edit', input: { file_path: `${REPO}/src/a.ts`, ...extra } }, env(REPO)), JSON.stringify(extra)).toBe(false);
    }
  });
});

describe('stop rules against the directory a device reports', () => {
  it('an absolute path inside the worktree is inside', () => {
    expect(stopOf(`rm -r ${REPO}/dist`, REPO)).toBeNull();
    expect(stopOf(`chmod -R 755 ${REPO}/scripts`, REPO)).toBeNull();
  });

  it.each([
    [`rm -rf ${REPO}/dist`, REPO],
    [`rm -r ${REPO}`, REPO],
    [`rm -r ${REPO}-evil/dist`, REPO],
    [`rm -r ${REPO}/dist/../../other`, REPO],
    [`rm -r ${REPO}/*`, REPO],
    ['rm -r /home/ala/code/other', REPO],
    [`rm -r ${REPO}/dist`, null],
    ['rm -r /srv/data', '/'],
    ['rm -r /home/ala/code', '/home/ala'],
  ])('%s from %s still stops', (command, cwd) => {
    expect(stopOf(command, cwd)).toBe('rm_recursive');
  });

  it.each([
    [`chmod -R 755 ${REPO}/scripts/../../other`, REPO],
    [`chmod -R 777 ${REPO}/scripts`, REPO],
    [`chown -R ala ${REPO}/scripts`, null],
  ])('%s from %s still stops', (command, cwd) => {
    expect(stopOf(command, cwd)).toBe('chmod_recursive');
  });
});
