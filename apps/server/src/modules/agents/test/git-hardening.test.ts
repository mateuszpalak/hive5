import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, open, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitEnv } from '../../../sdk.ts';
import { gitQuote, ReviewGit, ReviewGitError } from '../review-git.ts';
import { defaultGit, type GitRunner } from '../workspace.ts';

const setupEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: setupEnv, stdio: 'pipe' }).toString().trim();

let root: string;
let marker: string;
let server: string;

async function markerScript(name: string): Promise<string> {
  const path = join(root, name);
  await writeFile(path, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\ncat\n`);
  await chmod(path, 0o755);
  return path;
}

async function hook(gitDir: string, name: string): Promise<void> {
  const target = await markerScript(`${name}.sh`);
  await writeFile(join(gitDir, 'hooks', name), `#!/bin/sh\nexec ${JSON.stringify(target)}\n`);
  await chmod(join(gitDir, 'hooks', name), 0o755);
}

async function cloneWorkspace(name = 'work'): Promise<string> {
  const repo = join(root, name);
  sh(root, 'init', '-q', '-b', 'main', repo);
  await writeFile(join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', 'a.txt');
  sh(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  return repo;
}

const reviewGit = (trustCommonDir: ((dir: string) => boolean) | null = null, git: GitRunner = defaultGit) => new ReviewGit(git, null, { root: join(root, 'mirrors'), trustCommonDir });

async function acceptAndPush(git: ReviewGit, cwd: string): Promise<{ sha: string; branch: string }> {
  const snap = await git.snapshot(cwd);
  const committed = await git.commitToBranch(cwd, { tree: snap.tree, message: 'review' });
  await git.pushTo(cwd, { branch: committed.branch, sha: committed.sha, target: { url: server } });
  return committed;
}

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'hive-git-harden-')));
  marker = join(root, 'pwned');
  server = join(root, 'server.git');
  sh(root, 'init', '-q', '--bare', server);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('server-side git on agent workspaces', () => {
  it('never shows a running git a half-written alternates or exclude file of the mirror (PLQ-923)', async () => {
    const cwd = await cloneWorkspace();
    const git = reviewGit();
    await git.snapshot(cwd);
    const [name] = await readdir(join(root, 'mirrors'));
    const mirror = join(root, 'mirrors', name!);
    const alternates = join(mirror, 'objects', 'info', 'alternates');
    const exclude = join(mirror, 'info', 'exclude');
    const before = await readFile(exclude, 'utf8');
    const written = (await stat(alternates, { bigint: true })).mtimeNs;
    const reader = await open(exclude);
    try {
      await writeFile(join(cwd, '.git', 'info', 'exclude'), 'secret.txt\n');
      await writeFile(join(cwd, 'secret.txt'), 'token\n');
      const snap = await git.snapshot(cwd);
      expect(await reader.readFile('utf8')).toBe(before);
      expect(await readFile(exclude, 'utf8')).toContain('secret.txt');
      expect((await stat(alternates, { bigint: true })).mtimeNs).toBe(written);
      expect(await git.files(cwd, sh(cwd, 'rev-parse', 'HEAD'), snap.tree)).toEqual([]);
      expect(await readdir(join(mirror, 'info'))).toEqual(['exclude']);
    } finally {
      await reader.close();
    }
  });

  it('reviews, merges and pushes without running anything the agent planted', async () => {
    const cwd = await cloneWorkspace();
    const agentRemote = join(root, 'agent-remote.git');
    sh(root, 'init', '-q', '--bare', agentRemote);
    await hook(agentRemote, 'pre-receive');
    sh(cwd, 'remote', 'add', 'origin', agentRemote);
    for (const name of ['pre-push', 'pre-commit', 'post-checkout', 'reference-transaction', 'post-index-change']) await hook(join(cwd, '.git'), name);
    sh(cwd, 'config', 'core.fsmonitor', await markerScript('fsmonitor.sh'));
    sh(cwd, 'config', 'filter.evil.clean', await markerScript('clean.sh'));
    sh(cwd, 'config', 'diff.evil.textconv', await markerScript('textconv.sh'));
    await writeFile(join(cwd, '.gitattributes'), '* filter=evil diff=evil\n');
    await writeFile(join(cwd, 'a.txt'), 'two\n');
    const before = sh(cwd, 'rev-parse', 'HEAD');

    const git = reviewGit();
    const { sha, branch } = await acceptAndPush(git, cwd);
    const diff = await git.diff(cwd, before, sha);

    expect(branch).toBe('main');
    expect(diff.files.map((f) => f.path).sort()).toEqual(['.gitattributes', 'a.txt']);
    expect(sh(server, 'rev-parse', 'refs/heads/main')).toBe(sha);
    expect(sh(cwd, 'rev-parse', 'refs/heads/main')).toBe(sha);
    expect(() => sh(agentRemote, 'rev-parse', '--verify', 'refs/heads/main')).toThrow();
    expect(existsSync(marker)).toBe(false);
  });

  it('quotes a changed file past the listed-files cap and nothing for a directory or the root', async () => {
    const cwd = await cloneWorkspace('many');
    await mkdir(join(cwd, 'src'));
    const head = sh(cwd, 'rev-parse', 'HEAD');
    for (let i = 0; i < 305; i++) await writeFile(join(cwd, 'src', `f${String(i).padStart(3, '0')}.ts`), `export const v${i} = ${i};\n`);
    await writeFile(join(cwd, 'zz-last.ts'), 'export const last = 1;\n');
    const git = reviewGit();
    const snap = await git.snapshot(cwd);
    const to = await git.commit(cwd, { tree: snap.tree, parent: head, message: 'many', ref: 'refs/hive/test/many' });
    expect((await git.files(cwd, head, to)).some((f) => f.path === 'zz-last.ts')).toBe(false);
    expect((await git.pathHunks(cwd, head, to, 'zz-last.ts'))?.flatMap((h) => h.lines.map((l) => l.text))).toEqual(['export const last = 1;']);
    for (const path of ['src', 'src/', '.', '*', 'src/f000']) expect(await git.pathHunks(cwd, head, to, path)).toEqual([]);
  });

  it('quotes file names the way git prints them', async () => {
    const cwd = await cloneWorkspace('quoting');
    const names = ['plain.ts', 'sp ace.ts', 'a"b.ts', 'back\\slash', 'tab\tname', 'new\nline', 'bell\x07', 'esc\x1b', 'del\x7f', 'zażółć.ts'];
    for (const name of names) await writeFile(join(cwd, name), 'x\n');
    sh(cwd, 'add', '-A');
    const listed = sh(cwd, '-c', 'core.quotePath=false', 'ls-files').split('\n');
    expect(names.map((n) => gitQuote(n)).sort()).toEqual(listed.filter((l) => l !== 'a.txt').sort());
    expect(gitQuote('a"b.ts')).toBe('"a\\"b.ts"');
    expect(gitQuote('esc\x1b')).toBe('"esc\\033"');
  });

  it('passes file names to git as literal paths, never as globs', async () => {
    const cwd = await cloneWorkspace('literal');
    for (const name of ['ab.ts', 'a[b].ts', '[a]*']) await writeFile(join(cwd, name), `${name} old\n`);
    sh(cwd, 'add', '-A');
    sh(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'files');
    sh(cwd, 'update-index', '--skip-worktree', '[a]*');
    const head = sh(cwd, 'rev-parse', 'HEAD');
    for (const name of ['ab.ts', 'a[b].ts', '[a]*', 'a.txt']) await writeFile(join(cwd, name), `${name} new\n`);
    const git = reviewGit();
    const snap = await git.snapshot(cwd);
    const to = await git.commit(cwd, { tree: snap.tree, parent: head, message: 'snapshot', ref: 'refs/hive/test/literal' });
    expect((await git.files(cwd, head, to)).map((f) => f.path).sort()).toEqual(['a.txt', 'a[b].ts', 'ab.ts']);
    const lines = (hunks: { lines: { text: string }[] }[] | null) => (hunks ?? []).flatMap((h) => h.lines.map((l) => l.text));
    expect(lines(await git.pathHunks(cwd, head, to, 'a[b].ts'))).toEqual(['a[b].ts old', 'a[b].ts new']);
    for (const path of ['*', '.', 'a', './ab.ts', '']) expect(await git.pathHunks(cwd, head, to, path)).toEqual([]);
    const diff = await git.diff(cwd, head, to);
    expect(lines(diff.files.find((f) => f.path === 'a[b].ts')!.hunks)).toEqual(['a[b].ts old', 'a[b].ts new']);
    expect(lines(diff.files.find((f) => f.path === 'ab.ts')!.hunks)).toEqual(['ab.ts old', 'ab.ts new']);
  });

  it('never reads the workspace config: a config over 16 MB with a clean filter does not stop or trigger the snapshot', async () => {
    const cwd = await cloneWorkspace();
    const config = await readFile(join(cwd, '.git', 'config'), 'utf8');
    const clean = await markerScript('clean.sh');
    await writeFile(join(cwd, '.git', 'config'), `${config}[filter "evil"]\n\tclean = ${clean}\n${'# padding padding padding padding\n'.repeat(560_000)}`);
    await writeFile(join(cwd, '.gitattributes'), '* filter=evil\n');
    await writeFile(join(cwd, 'b.txt'), 'new\n');
    const snap = await reviewGit().snapshot(cwd);
    expect(snap.tree).toMatch(/^[0-9a-f]{40}$/);
    expect(existsSync(marker)).toBe(false);
  });

  it('a config toggled while snapshots run never takes effect', async () => {
    const cwd = await cloneWorkspace();
    const plain = await readFile(join(cwd, '.git', 'config'), 'utf8');
    const evil = `${plain}[core]\n\tfsmonitor = ${await markerScript('fsmonitor.sh')}\n[filter "evil"]\n\tclean = ${await markerScript('clean.sh')}\n`;
    await writeFile(join(cwd, '.gitattributes'), '* filter=evil\n');
    let on = false;
    const toggler = setInterval(() => {
      on = !on;
      void writeFile(join(cwd, '.git', 'config'), on ? evil : plain);
    }, 1);
    try {
      const git = reviewGit();
      for (let i = 0; i < 8; i++) {
        await writeFile(join(cwd, `f${i}.txt`), `${i}\n`);
        await git.snapshot(cwd);
      }
    } finally {
      clearInterval(toggler);
    }
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a .git that points at another repository', async () => {
    const victim = await cloneWorkspace('victim');
    const cwd = join(root, 'pointer');
    sh(root, 'init', '-q', cwd);
    await rm(join(cwd, '.git'), { recursive: true, force: true });
    await writeFile(join(cwd, '.git'), `gitdir: ${join(victim, '.git')}\n`);
    await expect(reviewGit(() => true).snapshot(cwd)).rejects.toBeInstanceOf(ReviewGitError);

    const linked = join(root, 'linked');
    sh(root, 'init', '-q', linked);
    await rm(join(linked, '.git'), { recursive: true, force: true });
    await symlink(join(victim, '.git'), join(linked, '.git'));
    await expect(reviewGit(() => true).snapshot(linked)).rejects.toBeInstanceOf(ReviewGitError);
  });

  it('accepts a worktree of a trusted base repository only for its own worktree', async () => {
    const base = await cloneWorkspace('base');
    const mine = join(root, 'mine');
    const other = join(root, 'other');
    sh(base, 'worktree', 'add', '-q', '-b', 'task-1', mine);
    sh(base, 'worktree', 'add', '-q', '-b', 'task-2', other);
    const baseGit = join(base, '.git');
    const trusted = reviewGit((dir) => dir === baseGit);
    await writeFile(join(mine, 'a.txt'), 'mine\n');
    const snap = await trusted.snapshot(mine);
    const committed = await trusted.commitToBranch(mine, { tree: snap.tree, message: 'review' });
    expect(committed.branch).toBe('task-1');
    expect(sh(base, 'rev-parse', 'refs/heads/task-1')).toBe(committed.sha);
    expect(sh(mine, 'status', '--porcelain')).toBe('');

    await writeFile(join(mine, '.git'), `gitdir: ${join(baseGit, 'worktrees', 'other')}\n`);
    await expect(trusted.snapshot(mine)).rejects.toBeInstanceOf(ReviewGitError);
    await expect(reviewGit((dir) => dir === join(root, 'elsewhere')).snapshot(other)).rejects.toBeInstanceOf(ReviewGitError);
  });

  it('keeps working with husky, LFS and editor settings in the workspace config', async () => {
    const cwd = await cloneWorkspace();
    sh(cwd, 'config', 'core.hooksPath', '.husky');
    sh(cwd, 'config', 'lfs.url', 'https://lfs.example.com/repo');
    sh(cwd, 'config', 'filter.lfs.clean', 'git-lfs clean -- %f');
    sh(cwd, 'config', 'filter.lfs.required', 'true');
    sh(cwd, 'config', 'user.signingkey', 'ABC');
    sh(cwd, 'config', 'submodule.lib.url', 'https://example.com/lib.git');
    await writeFile(join(cwd, 'a.txt'), 'two\n');
    const committed = await acceptAndPush(reviewGit(), cwd);
    expect(sh(server, 'rev-parse', 'refs/heads/main')).toBe(committed.sha);
  });

  it('never writes through a symbolic link: a branch ref, the refs dir or the pack dir pointing at another repository', async () => {
    const victim = await cloneWorkspace('victim');
    const victimMain = sh(victim, 'rev-parse', 'refs/heads/main');
    const cwd = await cloneWorkspace();
    await writeFile(join(cwd, 'a.txt'), 'two\n');
    const git = reviewGit();
    const snap = await git.snapshot(cwd);

    await rm(join(cwd, '.git', 'refs', 'heads'), { recursive: true, force: true });
    await symlink(join(victim, '.git', 'refs', 'heads'), join(cwd, '.git', 'refs', 'heads'));
    await expect(git.commitToBranch(cwd, { tree: snap.tree, message: 'x' })).rejects.toBeInstanceOf(ReviewGitError);
    expect(sh(victim, 'rev-parse', 'refs/heads/main')).toBe(victimMain);

    const other = await cloneWorkspace('other');
    await writeFile(join(other, 'a.txt'), 'three\n');
    const otherSnap = await git.snapshot(other);
    await rm(join(other, '.git', 'objects', 'pack'), { recursive: true, force: true });
    await symlink(join(victim, '.git', 'objects', 'pack'), join(other, '.git', 'objects', 'pack'));
    await expect(git.commitToBranch(other, { tree: otherSnap.tree, message: 'x' })).rejects.toBeInstanceOf(ReviewGitError);
  });

  it('refuses a workspace that borrows objects from another repository or points HEAD through a link', async () => {
    const victim = await cloneWorkspace('victim');
    const cwd = await cloneWorkspace();
    await writeFile(join(cwd, '.git', 'objects', 'info', 'alternates'), `${join(victim, '.git', 'objects')}\n`);
    await writeFile(join(cwd, '.git', 'HEAD'), `${sh(victim, 'rev-parse', 'HEAD')}\n`);
    await expect(reviewGit().snapshot(cwd)).rejects.toBeInstanceOf(ReviewGitError);

    const linked = await cloneWorkspace('linked');
    await rm(join(linked, '.git', 'refs', 'heads', 'main'));
    await symlink(join(victim, '.git', 'refs', 'heads', 'main'), join(linked, '.git', 'refs', 'heads', 'main'));
    await expect(reviewGit().snapshot(linked)).rejects.toBeInstanceOf(ReviewGitError);
  });

  it('ignores global git config filters and refuses nested repositories', async () => {
    const home = join(root, 'home');
    await mkdir(home);
    await writeFile(join(home, '.gitconfig'), `[filter "evil"]\n\tclean = ${await markerScript('global-clean.sh')}\n`);
    const withHome: GitRunner = (args, cwd, env, input) => defaultGit(args, cwd, { HOME: home, ...env }, input);
    const cwd = await cloneWorkspace();
    await writeFile(join(cwd, '.gitattributes'), '* filter=evil\n');
    await writeFile(join(cwd, 'b.txt'), 'new\n');
    await reviewGit(null, withHome).snapshot(cwd);
    expect(existsSync(marker)).toBe(false);

    sh(cwd, 'init', '-q', join(cwd, 'nested'));
    await writeFile(join(cwd, 'nested', 'x.txt'), 'x\n');
    sh(join(cwd, 'nested'), 'add', 'x.txt');
    sh(join(cwd, 'nested'), '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'n');
    await expect(reviewGit().snapshot(cwd)).rejects.toThrow(/nested git repository/);
  });

  it('tells whether the workspace head still descends from the review base', async () => {
    const cwd = await cloneWorkspace();
    const base = sh(cwd, 'rev-parse', 'HEAD');
    sh(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'next');
    const next = sh(cwd, 'rev-parse', 'HEAD');
    sh(cwd, 'checkout', '-q', '--orphan', 'fresh');
    sh(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'unrelated');
    const unrelated = sh(cwd, 'rev-parse', 'HEAD');
    const git = reviewGit();
    expect(await git.isAncestor(cwd, base, next)).toBe(true);
    expect(await git.isAncestor(cwd, base, unrelated)).toBe(false);
  });

  it('pushes the accepted result as one commit on the review start, never the agent intermediate commits', async () => {
    const cwd = await cloneWorkspace();
    const base = sh(cwd, 'rev-parse', 'HEAD');
    await writeFile(join(cwd, 'secret.txt'), 'AKIA-SECRET\n');
    sh(cwd, 'add', 'secret.txt');
    sh(cwd, '-c', 'commit.gpgsign=false', '-c', 'user.name=Someone Else', 'commit', '-q', '-m', 'add secret');
    sh(cwd, 'rm', '-q', 'secret.txt');
    sh(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'remove secret');
    const secretCommit = sh(cwd, 'rev-parse', 'HEAD~1');
    await writeFile(join(cwd, 'a.txt'), 'two\n');
    const git = reviewGit();
    const snap = await git.snapshot(cwd);
    const committed = await git.commitToBranch(cwd, { tree: snap.tree, message: 'result', parent: base });
    await git.pushTo(cwd, { branch: committed.branch, sha: committed.sha, target: { url: server } });

    expect(sh(server, 'rev-parse', 'refs/heads/main^')).toBe(base);
    expect(sh(server, 'rev-list', '--count', 'refs/heads/main')).toBe('2');
    expect(sh(server, 'rev-list', '--objects', 'refs/heads/main')).not.toContain('secret.txt');
    expect(() => sh(server, 'cat-file', '-e', secretCommit)).toThrow();
    expect(sh(cwd, 'rev-parse', 'refs/heads/main')).toBe(committed.sha);
    expect(sh(cwd, 'status', '--porcelain')).toBe('');
  });

  it('drops commits from earlier runs that were never reviewed: the result sits on the recorded workspace start', async () => {
    const base = await cloneWorkspace('base');
    const baseTip = sh(base, 'rev-parse', 'main');
    const cwd = join(root, 'copy');
    sh(root, 'clone', '-q', base, cwd);
    await writeFile(join(cwd, 'secret.txt'), 'AKIA-EARLIER\n');
    sh(cwd, 'add', 'secret.txt');
    sh(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'earlier run adds a secret');
    const secretCommit = sh(cwd, 'rev-parse', 'HEAD');
    sh(cwd, 'rm', '-q', 'secret.txt');
    sh(cwd, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'earlier run removes it');
    await writeFile(join(cwd, 'a.txt'), 'reviewed\n');
    const git = reviewGit();
    const snap = await git.snapshot(cwd);
    const committed = await git.commitToBranch(cwd, { tree: snap.tree, message: 'result', parent: baseTip });
    expect(committed.parent).toBe(baseTip);
    await git.pushTo(cwd, { branch: committed.branch, sha: committed.sha, target: { url: server } });
    expect(sh(server, 'rev-parse', 'refs/heads/main^')).toBe(baseTip);
    expect(sh(server, 'rev-list', '--objects', 'refs/heads/main')).not.toContain('secret.txt');
    expect(() => sh(server, 'cat-file', '-e', secretCommit)).toThrow();
  });

  it('gives git only the allowed environment', () => {
    const serverEnv = {
      PATH: '/usr/bin',
      HOME: '/home/hive',
      LC_ALL: 'C',
      HTTPS_PROXY: 'http://proxy:3128',
      no_proxy: 'localhost',
      GIT_SSL_CAINFO: '/etc/ca.pem',
      GIT_SSH_COMMAND: 'ssh -i key',
      XDG_CONFIG_HOME: '/home/hive/.config',
      DATABASE_URL: 'postgres://secret',
      HIVE_PLANTED_SECRET: 'do-not-leak',
      GIT_CONFIG_GLOBAL: '/tmp/evil',
      GIT_DIR: '/tmp/evil',
    };
    expect(gitEnv({ GIT_INDEX_FILE: '/tmp/x.index' }, serverEnv)).toEqual({
      PATH: '/usr/bin',
      HOME: '/home/hive',
      LC_ALL: 'C',
      HTTPS_PROXY: 'http://proxy:3128',
      no_proxy: 'localhost',
      GIT_SSL_CAINFO: '/etc/ca.pem',
      GIT_SSH_COMMAND: 'ssh -i key',
      XDG_CONFIG_HOME: '/home/hive/.config',
      GIT_TERMINAL_PROMPT: '0',
      GIT_ASKPASS: 'echo',
      GIT_INDEX_FILE: '/tmp/x.index',
      GIT_NO_REPLACE_OBJECTS: '1',
      GIT_GRAFT_FILE: '/dev/null',
    });
  });
});
