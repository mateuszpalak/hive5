import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { lstat, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  parseDeviceWorkspace,
  type DeviceReviewOp,
  type DeviceReviewResult,
  type DiffHunk,
  type DiffLine,
  type ResultFileChange,
  type ResultFileChangeKind,
  type ResultFileDiff,
  type RunnersService,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { defaultGit, githubAuthEnv, type GitRunner } from './workspace.ts';
import { indexForWrite, packDirForWrite, readHead, WorkspaceGit, WorkspaceGitError, writeBranch, type CommonDirTrust, type WorkspaceRepo } from './workspace-git.ts';

const IDENTITY = { GIT_AUTHOR_NAME: 'Hive5', GIT_AUTHOR_EMAIL: 'hive5@localhost', GIT_COMMITTER_NAME: 'Hive5', GIT_COMMITTER_EMAIL: 'hive5@localhost' } as const;
const SAFE_DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M'] as const;
const SHA_RE = /^[0-9a-f]{40,64}$/;

export const MAX_DIFF_FILES = 300;
const HIVE_MANAGED_PATHS = ['.claude', '.claude/skills', '.claude/settings.json', '.claude/settings.local.json', 'CLAUDE.local.md'];
export const MAX_SNAPSHOT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_SNAPSHOT_NEW_BYTES = 200 * 1024 * 1024;
export const MAX_SNAPSHOT_NEW_FILES = 20_000;
export const MAX_FILE_PATCH_BYTES = 256 * 1024;
export const MAX_TOTAL_PATCH_BYTES = 2 * 1024 * 1024;

export interface WorktreeSnapshot {
  head: string;
  tree: string;
}

const literalPathspec = (path: string): string => `:(literal)${path}`;

const C_ESCAPES: Readonly<Record<string, string>> = { '\x07': 'a', '\b': 'b', '\t': 't', '\n': 'n', '\v': 'v', '\f': 'f', '\r': 'r', '"': '"', '\\': '\\' };

export function gitQuote(name: string): string {
  let quoted = false;
  let out = '';
  for (const ch of name) {
    const code = ch.charCodeAt(0);
    const letter = C_ESCAPES[ch];
    if (letter !== undefined) out += `\\${letter}`;
    else if (code < 0x20 || code === 0x7f) out += `\\${code.toString(8).padStart(3, '0')}`;
    else {
      out += ch;
      continue;
    }
    quoted = true;
  }
  return quoted ? `"${out}"` : name;
}

function patchIsOnlyFor(patch: string, path: string): boolean {
  const headers = patch.split('\n').filter((line) => line.startsWith('diff --git '));
  return headers.length === 1 && headers[0] === `diff --git ${gitQuote(`a/${path}`)} ${gitQuote(`b/${path}`)}`;
}

export class ReviewGitError extends Error {
  readonly code: 'not-a-repository' | 'missing-commit' | 'git-failed' | 'device-unavailable';
  constructor(code: ReviewGitError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export const resultRef = (reviewId: string, name: string): string => `refs/hive/results/${reviewId}/${name}`;

export type DeviceReviewer = <T extends DeviceReviewOp>(deviceId: string, request: T & { cwd: string }) => Promise<DeviceReviewResult<T['op']>>;

export function deviceReviewer(ctx: Pick<ModuleContext, 'services'>): DeviceReviewer {
  return async (deviceId, request) => {
    const runners: RunnersService | undefined = ctx.services.optional('runners');
    if (!runners) throw new ReviewGitError('device-unavailable', 'The changes are on a device, and devices are not available on this server.');
    if (!runners.deviceRunner(deviceId)?.isAvailable()) throw new ReviewGitError('device-unavailable', 'The device with these changes is offline. Start the Hive5 app on it and try again.');
    if (!runners.supportsFeature(deviceId, 'result_snapshots'))
      throw new ReviewGitError('device-unavailable', 'The device with these changes has an older Hive5 app without result reviews. Update the Hive5 app on it.');
    try {
      return await runners.reviewGit(deviceId, request);
    } catch (err) {
      throw new ReviewGitError('git-failed', (err instanceof Error ? err.message : String(err)).slice(0, 500));
    }
  };
}

function trustedCommonDirs(ctx: Pick<ModuleContext, 'db' | 'config'>): CommonDirTrust {
  return async (commonDir, workspace) => {
    const rows = await ctx.db<{ path: string | null; managed: string | null }[]>`
      WITH projects_of_workspace AS (
        SELECT DISTINCT coalesce(r.project_id, (r.context ->> 'projectId')::uuid) AS project_id FROM agent_runs r WHERE r.cwd = ${workspace}
      )
      SELECT CASE WHEN pr.source_kind = 'path' THEN pr.source END AS path, pr.id::text AS managed
        FROM project_repos pr WHERE pr.project_id IN (SELECT project_id FROM projects_of_workspace)
      UNION ALL
      SELECT p.settings ->> 'repoPath' AS path, p.id::text AS managed
        FROM projects p WHERE p.id IN (SELECT project_id FROM projects_of_workspace)`;
    const reposRoot = join(ctx.config.dataDir, 'repos');
    for (const { path, managed } of rows) {
      const candidates = [path ? join(path, '.git') : null, managed ? join(reposRoot, managed, '.git') : null];
      for (const candidate of candidates) if (candidate && (await realpath(candidate).catch(() => null)) === commonDir) return true;
    }
    return false;
  };
}

export function reviewGitFor(ctx: Pick<ModuleContext, 'services' | 'db' | 'config'>): ReviewGit {
  return new ReviewGit(defaultGit, deviceReviewer(ctx), { root: join(ctx.config.dataDir, 'review-git'), trustCommonDir: trustedCommonDirs(ctx) });
}

export interface PushTarget {
  url: string;
  gitArgs?: readonly string[];
  env?: Readonly<Record<string, string>>;
  token?: string | null;
}

export class ReviewGit {
  readonly #device: DeviceReviewer | null;
  readonly #local: WorkspaceGit;

  constructor(git: GitRunner = defaultGit, device: DeviceReviewer | null = null, local: { root: string; trustCommonDir?: CommonDirTrust | null } = { root: join(tmpdir(), 'hive-review-git') }) {
    this.#device = device;
    this.#local = new WorkspaceGit({ root: local.root, git, trustCommonDir: local.trustCommonDir ?? null });
  }

  async #open(cwd: string): Promise<{ repo: WorkspaceRepo; mirror: string; head: string | null; branch: string | null }> {
    try {
      const repo = await this.#local.resolve(cwd);
      const { sha, branch } = await readHead(repo);
      const mirror = await this.#local.mirror(repo, sha?.length === 64 ? 'sha256' : 'sha1');
      return { repo, mirror, head: sha, branch };
    } catch (err) {
      if (err instanceof WorkspaceGitError) throw new ReviewGitError('not-a-repository', err.message);
      throw err;
    }
  }

  #in(mirror: string, args: string[], opts: { workTree?: string; index?: string; env?: Record<string, string>; input?: string } = {}): Promise<string> {
    return this.#local.run(mirror, args, opts);
  }

  #onDevice(cwd: string): { ask: <T extends DeviceReviewOp>(op: T) => Promise<DeviceReviewResult<T['op']>> } | null {
    const where = parseDeviceWorkspace(cwd);
    if (!where) return null;
    const device = this.#device;
    if (!device) throw new ReviewGitError('device-unavailable', 'The changes are on a device, and devices are not available here.');
    return { ask: (op) => device(where.deviceId, { ...op, cwd: where.cwd }) };
  }

  isRepository(cwd: string): boolean {
    if (parseDeviceWorkspace(cwd)) return this.#device !== null;
    return existsSync(join(cwd, '.git'));
  }

  async snapshot(cwd: string): Promise<WorktreeSnapshot> {
    const dev = this.#onDevice(cwd);
    if (dev) return dev.ask({ op: 'snapshot' });
    if (!this.isRepository(cwd)) throw new ReviewGitError('not-a-repository', 'The working directory is not a git repository');
    const { repo, mirror, head } = await this.#open(cwd);
    if (!head) throw new ReviewGitError('missing-commit', 'The repository has no commits');
    const index = join(tmpdir(), `hive-review-${randomUUID()}.index`);
    const opts = { workTree: repo.cwd, index };
    try {
      await this.#in(mirror, ['read-tree', head], opts);
      const tooLarge = await this.#oversizedPaths(mirror, repo, opts);
      await this.#in(mirror, ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { ...opts, input: ['.', ...tooLarge.map((p) => `:(exclude,literal)${p}`)].join('\0') });
      await this.#refuseNewGitlinks(mirror, head, opts);
      const hidden = [...new Set([...(await this.#skipWorktreePaths(mirror, repo)), ...(await this.#managedLinks(mirror, head))])];
      if (hidden.length) await this.#in(mirror, ['reset', '-q', head, '--', ...hidden.map(literalPathspec)], opts).catch(() => '');
      const tree = await this.#in(mirror, ['write-tree'], opts);
      return { head, tree };
    } finally {
      await rm(index, { force: true });
    }
  }

  async #oversizedPaths(mirror: string, repo: WorkspaceRepo, opts: { workTree: string; index: string }): Promise<string[]> {
    const list = async (args: string[]) => (await this.#in(mirror, ['ls-files', '-z', ...args], opts)).split('\0').filter(Boolean);
    const [tracked, untracked] = await Promise.all([list([]), list(['-o', '--exclude-standard'])]);
    if (untracked.length > MAX_SNAPSHOT_NEW_FILES)
      throw new ReviewGitError('git-failed', `The working directory has more than ${MAX_SNAPSHOT_NEW_FILES} new files; add them to .gitignore or commit fewer at once`);
    const skipped: string[] = [];
    let added = 0;
    for (const [path, isNew] of [...tracked.map((p) => [p, false] as const), ...untracked.map((p) => [p, true] as const)]) {
      const info = await lstat(join(repo.cwd, path)).catch(() => null);
      if (!info?.isFile()) continue;
      if (info.size > MAX_SNAPSHOT_FILE_BYTES) skipped.push(path);
      else if (isNew) added += info.size;
    }
    if (added > MAX_SNAPSHOT_NEW_BYTES) throw new ReviewGitError('git-failed', 'The new files in the working directory are too large for a review snapshot; add build output to .gitignore');
    return skipped;
  }

  async #refuseNewGitlinks(mirror: string, head: string, opts: { workTree: string; index: string }): Promise<void> {
    const gitlinks = (raw: string, pick: (entry: string) => string | null) =>
      new Set(
        raw
          .split('\0')
          .filter(Boolean)
          .map(pick)
          .filter((e): e is string => e !== null),
      );
    const [indexed, committed] = await Promise.all([this.#in(mirror, ['ls-files', '-s', '-z'], opts), this.#in(mirror, ['ls-tree', '-r', '-z', head])]);
    const fromIndex = gitlinks(indexed, (e) => (e.startsWith('160000 ') ? `${e.split(' ')[1]} ${e.slice(e.indexOf('\t') + 1)}` : null));
    const fromHead = gitlinks(committed, (e) => (e.startsWith('160000 commit ') ? `${e.split(' ')[2]!.split('\t')[0]} ${e.slice(e.indexOf('\t') + 1)}` : null));
    if ([...fromIndex].some((entry) => !fromHead.has(entry)))
      throw new ReviewGitError('git-failed', 'The working directory contains a nested git repository; Hive5 does not snapshot nested repositories');
  }

  async #managedLinks(mirror: string, head: string): Promise<string[]> {
    const out = await this.#in(mirror, ['ls-tree', '-z', head, '--', ...HIVE_MANAGED_PATHS]).catch(() => '');
    return out
      .split('\0')
      .filter((entry) => entry.startsWith('120000 '))
      .map((entry) => entry.slice(entry.indexOf('\t') + 1));
  }

  async #skipWorktreePaths(mirror: string, repo: WorkspaceRepo): Promise<string[]> {
    const index = await indexForWrite(repo);
    if (!existsSync(index)) return [];
    const out = await this.#in(mirror, ['ls-files', '-v', '-z'], { workTree: repo.cwd, index }).catch(() => '');
    return out
      .split('\0')
      .filter((line) => line.startsWith('S '))
      .map((line) => line.slice(2));
  }

  async commit(cwd: string, input: { tree: string; parent: string; message: string; ref: string }): Promise<string> {
    const dev = this.#onDevice(cwd);
    if (dev) return (await dev.ask({ op: 'commit', ...input })).sha;
    const { mirror } = await this.#open(cwd);
    const sha = await this.#in(mirror, ['commit-tree', input.tree, '-p', input.parent, '-m', input.message], { env: IDENTITY });
    await this.#in(mirror, ['update-ref', input.ref, sha]);
    return sha;
  }

  async updateRef(cwd: string, ref: string, sha: string): Promise<void> {
    const dev = this.#onDevice(cwd);
    if (dev) return void (await dev.ask({ op: 'updateRef', ref, sha }));
    const { mirror } = await this.#open(cwd);
    await this.#in(mirror, ['update-ref', ref, sha]);
  }

  async deleteRef(cwd: string, ref: string): Promise<void> {
    const dev = this.#onDevice(cwd);
    if (dev) return void (await dev.ask({ op: 'deleteRef', ref }));
    const { mirror } = await this.#open(cwd);
    await this.#in(mirror, ['update-ref', '-d', ref]);
  }

  async branchOf(cwd: string): Promise<string | null> {
    const dev = this.#onDevice(cwd);
    if (dev)
      return dev.ask({ op: 'branch' }).then(
        (r) => r.branch ?? null,
        () => null,
      );
    return this.#open(cwd).then(
      (o) => o.branch,
      () => null,
    );
  }

  async treeOf(cwd: string, commit: string): Promise<string> {
    const dev = this.#onDevice(cwd);
    if (dev) return (await dev.ask({ op: 'tree', commit })).tree;
    const { mirror } = await this.#open(cwd);
    return this.#in(mirror, ['rev-parse', `${commit}^{tree}`]);
  }

  async hasCommit(cwd: string, sha: string): Promise<boolean> {
    if (!SHA_RE.test(sha)) return false;
    const dev = this.#onDevice(cwd);
    if (dev)
      return dev.ask({ op: 'hasCommit', sha }).then(
        (r) => r.exists,
        () => false,
      );
    const opened = await this.#open(cwd).catch(() => null);
    if (!opened) return false;
    return this.#in(opened.mirror, ['cat-file', '-e', `${sha}^{commit}`]).then(
      () => true,
      () => false,
    );
  }

  async files(cwd: string, from: string, to: string): Promise<ResultFileChange[]> {
    const dev = this.#onDevice(cwd);
    if (dev) return (await dev.ask({ op: 'files', from, to })).files.slice(0, MAX_DIFF_FILES);
    const { mirror } = await this.#open(cwd);
    const [numstat, status] = await Promise.all([this.#in(mirror, [...SAFE_DIFF, '--numstat', '-z', from, to]), this.#in(mirror, [...SAFE_DIFF, '--name-status', '-z', from, to])]);
    return mergeFileLists(parseNameStatus(status), parseNumstat(numstat)).slice(0, MAX_DIFF_FILES);
  }

  async diff(cwd: string, from: string, to: string): Promise<{ files: ResultFileDiff[]; truncated: boolean }> {
    const files = await this.files(cwd, from, to);
    const mirror = this.#onDevice(cwd) ? null : (await this.#open(cwd)).mirror;
    const patchOf =
      mirror === null ? this.#devicePatches(cwd, from, to, files) : (paths: string[]) => this.#in(mirror, [...SAFE_DIFF, '-U3', from, to, '--', ...paths.map(literalPathspec)]).catch(() => '');
    const out: ResultFileDiff[] = [];
    let total = 0;
    let truncated = false;
    for (const file of files) {
      if (total >= MAX_TOTAL_PATCH_BYTES) {
        truncated = true;
        break;
      }
      if (file.binary) {
        out.push({ ...file, hunks: [], tooLarge: false });
        continue;
      }
      const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
      const patch = await patchOf(paths);
      if (patch === null || patch.length > MAX_FILE_PATCH_BYTES) {
        out.push({ ...file, hunks: [], tooLarge: true });
        continue;
      }
      total += patch.length;
      out.push({ ...file, hunks: parseHunks(patch), tooLarge: false });
    }
    return { files: out, truncated: truncated || out.length < files.length };
  }

  #devicePatches(cwd: string, from: string, to: string, files: ResultFileChange[]): (paths: string[]) => Promise<string | null> {
    const dev = this.#onDevice(cwd)!;
    const wanted = files.filter((f) => !f.binary);
    const got = new Map<string, string | null>();
    let next = 0;
    return async (paths) => {
      const path = paths.at(-1)!;
      while (!got.has(path) && next < wanted.length) {
        const ask = wanted.slice(next, next + MAX_DIFF_FILES).map((f) => (f.oldPath ? { path: f.path, oldPath: f.oldPath } : { path: f.path }));
        const page = (await dev.ask({ op: 'patches', from, to, paths: ask })).patches;
        if (!page.length || page.some((p, i) => p.path !== ask[i]?.path)) throw new ReviewGitError('git-failed', 'The device sent an invalid diff');
        for (const p of page) got.set(p.path, p.patch);
        next += page.length;
      }
      return got.get(path) ?? null;
    };
  }

  async pathHunks(cwd: string, from: string, to: string, path: string): Promise<DiffHunk[] | null> {
    const dev = this.#onDevice(cwd);
    if (dev) {
      const [one] = (await dev.ask({ op: 'patches', from, to, paths: [{ path }] })).patches;
      if (!one || one.path !== path) throw new ReviewGitError('git-failed', 'The device sent an invalid diff');
      if (one.patch === null) return null;
      return patchIsOnlyFor(one.patch, path) ? parseHunks(one.patch) : [];
    }
    const { mirror } = await this.#open(cwd);
    const names = await this.#in(mirror, [...SAFE_DIFF, '--name-only', '-z', from, to, '--', literalPathspec(path)]);
    if (!path || !names.split('\0').includes(path)) return [];
    const patch = await this.#in(mirror, [...SAFE_DIFF, '-U3', from, to, '--', literalPathspec(path)]);
    return patch.length > MAX_FILE_PATCH_BYTES ? null : parseHunks(patch);
  }

  async commitToBranch(cwd: string, input: { tree: string; message: string; branch?: string | null; parent?: string }): Promise<{ sha: string; branch: string; parent?: string }> {
    const dev = this.#onDevice(cwd);
    if (dev) return dev.ask({ op: 'commitToBranch', tree: input.tree, message: input.message, ...(input.parent ? { parent: input.parent } : {}) });
    const { repo, mirror, head, branch } = await this.#open(cwd);
    if (!branch || !head) throw new ReviewGitError('git-failed', 'The working directory is not on a branch');
    if (input.branch && branch !== input.branch) throw new ReviewGitError('git-failed', `The working directory is no longer on the branch ${input.branch}`);
    const parent = input.parent ? await this.#in(mirror, ['rev-parse', '--verify', '--end-of-options', `${input.parent}^{commit}`]) : head;
    const sha = await this.#in(mirror, ['commit-tree', input.tree, '-p', parent, '-m', input.message], { env: IDENTITY });
    try {
      const objects = await this.#in(mirror, ['rev-list', '--objects', sha, '--not', head]);
      const packDir = await packDirForWrite(repo);
      await this.#in(mirror, ['pack-objects', '-q', join(packDir, 'pack')], {
        input: `${objects}\n`,
        env: { GIT_OBJECT_DIRECTORY: repo.objectsDir, GIT_ALTERNATE_OBJECT_DIRECTORIES: join(mirror, 'objects') },
      });
      const hidden = await this.#skipWorktreePaths(mirror, repo);
      await writeBranch(repo, branch, sha, head);
      const index = await indexForWrite(repo);
      await this.#in(mirror, ['read-tree', sha], { index });
      for (const path of hidden) await this.#in(mirror, ['update-index', '--skip-worktree', '--', path], { workTree: repo.cwd, index }).catch(() => '');
    } catch (err) {
      if (err instanceof WorkspaceGitError) throw new ReviewGitError('git-failed', err.message);
      throw err;
    }
    return { sha, branch, parent };
  }

  async isAncestor(cwd: string, ancestor: string, descendant: string): Promise<boolean> {
    const { mirror } = await this.#open(cwd);
    const known = await this.#in(mirror, ['cat-file', '-e', `${descendant}^{commit}`]).then(
      () => true,
      () => false,
    );
    if (!known) return false;
    return this.#in(mirror, ['merge-base', '--is-ancestor', ancestor, descendant]).then(
      () => true,
      () => false,
    );
  }

  async pushTo(cwd: string, input: { branch: string; sha: string; target: PushTarget }): Promise<void> {
    if (!/^(?!-)[\w./-]{1,200}$/.test(input.branch) || input.branch.includes('..')) throw new ReviewGitError('git-failed', 'Invalid branch name');
    if (this.#onDevice(cwd)) throw new ReviewGitError('git-failed', 'Push from a device goes through the device');
    const { mirror } = await this.#open(cwd);
    const env = { ...(input.target.url.startsWith('https://github.com/') ? githubAuthEnv(input.target.token) : {}), ...input.target.env };
    await this.#in(mirror, [...(input.target.gitArgs ?? []), 'push', input.target.url, `${input.sha}:refs/heads/${input.branch}`], { env });
  }

  async pushFromDevice(cwd: string, input: { branch: string; sha: string; githubRepo: string }): Promise<void> {
    const dev = this.#onDevice(cwd);
    if (!dev) throw new ReviewGitError('git-failed', 'A server workspace is pushed with pushTo and the repository URL Hive5 stores');
    await dev.ask({ op: 'push', branch: input.branch, sha: input.sha, githubRepo: input.githubRepo });
  }
}

function parseNameStatus(raw: string): Map<string, { change: ResultFileChangeKind; oldPath: string | null }> {
  const parts = raw.split('\0').filter(Boolean);
  const out = new Map<string, { change: ResultFileChangeKind; oldPath: string | null }>();
  for (let i = 0; i < parts.length;) {
    const code = parts[i++] ?? '';
    if (code.startsWith('R') || code.startsWith('C')) {
      const oldPath = parts[i++] ?? '';
      const path = parts[i++] ?? '';
      out.set(path, { change: code.startsWith('R') ? 'renamed' : 'added', oldPath: code.startsWith('R') ? oldPath : null });
      continue;
    }
    const path = parts[i++] ?? '';
    out.set(path, { change: code === 'A' ? 'added' : code === 'D' ? 'deleted' : 'modified', oldPath: null });
  }
  return out;
}

function parseNumstat(raw: string): Map<string, { additions: number; deletions: number; binary: boolean }> {
  const parts = raw.split('\0');
  const out = new Map<string, { additions: number; deletions: number; binary: boolean }>();
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i];
    if (!entry) continue;
    const [add = '', del = '', path = ''] = entry.split('\t');
    let target = path;
    if (!path) {
      i += 2;
      target = parts[i] ?? '';
    }
    const binary = add === '-' && del === '-';
    out.set(target, { additions: binary ? 0 : Number(add) || 0, deletions: binary ? 0 : Number(del) || 0, binary });
  }
  return out;
}

function mergeFileLists(
  status: Map<string, { change: ResultFileChangeKind; oldPath: string | null }>,
  stats: Map<string, { additions: number; deletions: number; binary: boolean }>,
): ResultFileChange[] {
  return [...status.entries()]
    .map(([path, s]) => ({ path, oldPath: s.oldPath, change: s.change, ...(stats.get(path) ?? { additions: 0, deletions: 0, binary: false }) }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseHunks(patch: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split('\n')) {
    const m = HUNK_RE.exec(raw);
    if (m) {
      oldNo = Number(m[1]);
      newNo = Number(m[2]);
      current = { header: raw, oldStart: oldNo, newStart: newNo, lines: [] };
      hunks.push(current);
      continue;
    }
    if (!current) continue;
    const line = lineOf(raw, oldNo, newNo);
    if (!line) continue;
    if (line.oldNo !== null) oldNo++;
    if (line.newNo !== null) newNo++;
    current.lines.push(line);
  }
  return hunks;
}

function lineOf(raw: string, oldNo: number, newNo: number): DiffLine | null {
  switch (raw[0]) {
    case '+':
      return { kind: 'add', oldNo: null, newNo, text: raw.slice(1) };
    case '-':
      return { kind: 'del', oldNo, newNo: null, text: raw.slice(1) };
    case ' ':
      return { kind: 'context', oldNo, newNo, text: raw.slice(1) };
    default:
      return null;
  }
}
