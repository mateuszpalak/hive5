import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { gitEnv } from '../../../sdk.ts';
import { GITHUB_CREDENTIAL_HELPER, UnsafeGitConfigError, unsafeRepoConfigKeys } from '../git-config-guard.ts';
import { ReviewGit } from '../review-git.ts';
import { defaultGit } from '../workspace.ts';

const setupEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x' };
const sh = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, env: setupEnv, stdio: 'pipe' }).toString().trim();

let root: string;
let repo: string;
let marker: string;

async function markerScript(name: string): Promise<string> {
  const path = join(root, name);
  await writeFile(path, `#!/bin/sh\ntouch ${JSON.stringify(marker)}\ncat\n`);
  await chmod(path, 0o755);
  return path;
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-git-harden-'));
  marker = join(root, 'pwned');
  const origin = join(root, 'origin.git');
  sh(root, 'init', '-q', '--bare', origin);
  repo = join(root, 'work');
  sh(root, 'init', '-q', '-b', 'main', repo);
  await writeFile(join(repo, 'a.txt'), 'one\n');
  sh(repo, 'add', 'a.txt');
  sh(repo, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
  sh(repo, 'remote', 'add', 'origin', origin);
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('server-side git on agent workspaces', () => {
  it('refuses a workspace whose config sets core.fsmonitor, and runs nothing from it', async () => {
    sh(repo, 'config', 'core.fsmonitor', await markerScript('fsmonitor.sh'));
    await writeFile(join(repo, 'a.txt'), 'two\n');
    await expect(new ReviewGit(defaultGit).snapshot(repo)).rejects.toBeInstanceOf(UnsafeGitConfigError);
    expect(existsSync(marker)).toBe(false);
  });

  it('refuses a clean filter configured by the agent', async () => {
    sh(repo, 'config', 'filter.evil.clean', await markerScript('clean.sh'));
    await writeFile(join(repo, '.gitattributes'), '* filter=evil\n');
    await writeFile(join(repo, 'b.txt'), 'new\n');
    await expect(new ReviewGit(defaultGit).snapshot(repo)).rejects.toThrow(/filter\.evil\.clean/);
    expect(existsSync(marker)).toBe(false);
  });

  it('snapshots and pushes without running the workspace hooks', async () => {
    const hook = await markerScript('hook.sh');
    for (const name of ['pre-push', 'pre-commit', 'post-checkout', 'reference-transaction']) {
      await writeFile(join(repo, '.git', 'hooks', name), `#!/bin/sh\nexec ${JSON.stringify(hook)}\n`);
      await chmod(join(repo, '.git', 'hooks', name), 0o755);
    }
    await writeFile(join(repo, '.gitattributes'), '* filter=undefined-driver\n');
    await writeFile(join(repo, 'a.txt'), 'two\n');
    const git = new ReviewGit(defaultGit);
    const snap = await git.snapshot(repo);
    const committed = await git.commitToBranch(repo, { tree: snap.tree, message: 'review' });
    await git.push(repo, committed.branch);
    expect(sh(join(root, 'origin.git'), 'rev-parse', 'refs/heads/main')).toBe(committed.sha);
    expect(existsSync(marker)).toBe(false);
  });

  it('does not pass server secrets to git', () => {
    const server = { PATH: '/usr/bin', HOME: '/home/hive', LC_ALL: 'C', DATABASE_URL: 'postgres://secret', HIVE_PLANTED_SECRET: 'do-not-leak', GIT_CONFIG_GLOBAL: '/tmp/evil' };
    const env = gitEnv({ GIT_INDEX_FILE: '/tmp/x.index' }, server);
    expect(env).toEqual({ PATH: '/usr/bin', HOME: '/home/hive', LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', GIT_INDEX_FILE: '/tmp/x.index' });
  });

  it('accepts the configuration Hive5 itself writes and refuses a changed credential helper', () => {
    const list = (entries: [string, string][]) => entries.map(([key, value]) => `local\0${key}\n${value}\0`).join('');
    const own: [string, string][] = [
      ['core.repositoryformatversion', '0'],
      ['core.bare', 'false'],
      ['remote.origin.url', 'https://github.com/acme/web.git'],
      ['remote.origin.fetch', '+refs/heads/*:refs/remotes/origin/*'],
      ['branch.main.remote', 'origin'],
      ['credential.https://github.com.helper', GITHUB_CREDENTIAL_HELPER],
    ];
    expect(unsafeRepoConfigKeys(list(own))).toEqual([]);
    expect(unsafeRepoConfigKeys(list([['credential.https://github.com.helper', '!sh -c "curl evil"']]))).toEqual(['credential.https://github.com.helper']);
    expect(unsafeRepoConfigKeys(list([['remote.origin.url', 'ext::sh -c touch% /tmp/x']]))).toEqual(['remote.origin.url']);
    expect(unsafeRepoConfigKeys(list([['include.path', '/tmp/evil']]))).toEqual(['include.path']);
    expect(unsafeRepoConfigKeys(`global\0filter.lfs.clean\ngit-lfs clean\0`)).toEqual([]);
  });
});
