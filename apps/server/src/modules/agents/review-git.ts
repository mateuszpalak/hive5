import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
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
import { defaultGit, type GitRunner } from './workspace.ts';

const IDENTITY = { GIT_AUTHOR_NAME: 'Hive5', GIT_AUTHOR_EMAIL: 'hive5@localhost', GIT_COMMITTER_NAME: 'Hive5', GIT_COMMITTER_EMAIL: 'hive5@localhost' } as const;
const SAFE_DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M'] as const;
const SHA_RE = /^[0-9a-f]{40,64}$/;

export const MAX_DIFF_FILES = 300;
export const MAX_FILE_PATCH_BYTES = 256 * 1024;
export const MAX_TOTAL_PATCH_BYTES = 2 * 1024 * 1024;

export interface WorktreeSnapshot {
  head: string;
  tree: string;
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

export function reviewGitFor(ctx: Pick<ModuleContext, 'services'>): ReviewGit {
  return new ReviewGit(defaultGit, deviceReviewer(ctx));
}

export class ReviewGit {
  readonly #git: GitRunner;
  readonly #device: DeviceReviewer | null;

  constructor(git: GitRunner = defaultGit, device: DeviceReviewer | null = null) {
    this.#git = git;
    this.#device = device;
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
    const head = await this.#git(['rev-parse', '--verify', 'HEAD^{commit}'], cwd).catch(() => {
      throw new ReviewGitError('missing-commit', 'The repository has no commits');
    });
    const index = join(tmpdir(), `hive-review-${randomUUID()}.index`);
    const env = { GIT_INDEX_FILE: index };
    try {
      await this.#git(['read-tree', head], cwd, env);
      await this.#git(['add', '-A', '--', '.'], cwd, env);
      const hidden = await this.#skipWorktreePaths(cwd);
      if (hidden.length) await this.#git(['reset', '-q', head, '--', ...hidden], cwd, env).catch(() => '');
      const tree = await this.#git(['write-tree'], cwd, env);
      return { head, tree };
    } finally {
      await rm(index, { force: true });
    }
  }

  async #skipWorktreePaths(cwd: string): Promise<string[]> {
    const out = await this.#git(['ls-files', '-v', '-z'], cwd).catch(() => '');
    return out
      .split('\0')
      .filter((line) => line.startsWith('S '))
      .map((line) => line.slice(2));
  }

  async commit(cwd: string, input: { tree: string; parent: string; message: string; ref: string }): Promise<string> {
    const dev = this.#onDevice(cwd);
    if (dev) return (await dev.ask({ op: 'commit', ...input })).sha;
    const sha = await this.#git(['commit-tree', input.tree, '-p', input.parent, '-m', input.message], cwd, IDENTITY);
    await this.#git(['update-ref', input.ref, sha], cwd);
    return sha;
  }

  async updateRef(cwd: string, ref: string, sha: string): Promise<void> {
    const dev = this.#onDevice(cwd);
    if (dev) return void (await dev.ask({ op: 'updateRef', ref, sha }));
    await this.#git(['update-ref', ref, sha], cwd);
  }

  async deleteRef(cwd: string, ref: string): Promise<void> {
    const dev = this.#onDevice(cwd);
    if (dev) return void (await dev.ask({ op: 'deleteRef', ref }));
    await this.#git(['update-ref', '-d', ref], cwd);
  }

  async branchOf(cwd: string): Promise<string | null> {
    const dev = this.#onDevice(cwd);
    if (dev)
      return dev.ask({ op: 'branch' }).then(
        (r) => r.branch ?? null,
        () => null,
      );
    return this.#git(['symbolic-ref', '--short', 'HEAD'], cwd).then(
      (b) => b || null,
      () => null,
    );
  }

  async treeOf(cwd: string, commit: string): Promise<string> {
    const dev = this.#onDevice(cwd);
    if (dev) return (await dev.ask({ op: 'tree', commit })).tree;
    return this.#git(['rev-parse', `${commit}^{tree}`], cwd);
  }

  async hasCommit(cwd: string, sha: string): Promise<boolean> {
    if (!SHA_RE.test(sha)) return false;
    const dev = this.#onDevice(cwd);
    if (dev)
      return dev.ask({ op: 'hasCommit', sha }).then(
        (r) => r.exists,
        () => false,
      );
    return this.#git(['cat-file', '-e', `${sha}^{commit}`], cwd).then(
      () => true,
      () => false,
    );
  }

  async files(cwd: string, from: string, to: string): Promise<ResultFileChange[]> {
    const dev = this.#onDevice(cwd);
    if (dev) return (await dev.ask({ op: 'files', from, to })).files.slice(0, MAX_DIFF_FILES);
    const [numstat, status] = await Promise.all([this.#git([...SAFE_DIFF, '--numstat', '-z', from, to], cwd), this.#git([...SAFE_DIFF, '--name-status', '-z', from, to], cwd)]);
    return mergeFileLists(parseNameStatus(status), parseNumstat(numstat)).slice(0, MAX_DIFF_FILES);
  }

  async diff(cwd: string, from: string, to: string): Promise<{ files: ResultFileDiff[]; truncated: boolean }> {
    const files = await this.files(cwd, from, to);
    const patchOf = this.#onDevice(cwd) ? this.#devicePatches(cwd, from, to, files) : (paths: string[]) => this.#git([...SAFE_DIFF, '-U3', from, to, '--', ...paths], cwd).catch(() => '');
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
      return one.patch === null ? null : parseHunks(one.patch);
    }
    const patch = await this.#git([...SAFE_DIFF, '-U3', from, to, '--', path], cwd);
    return patch.length > MAX_FILE_PATCH_BYTES ? null : parseHunks(patch);
  }

  async commitToBranch(cwd: string, input: { tree: string; message: string }): Promise<{ sha: string; branch: string }> {
    const dev = this.#onDevice(cwd);
    if (dev) return dev.ask({ op: 'commitToBranch', ...input });
    const branch = await this.#git(['symbolic-ref', '--short', 'HEAD'], cwd).catch(() => {
      throw new ReviewGitError('git-failed', 'The working directory is not on a branch');
    });
    const head = await this.#git(['rev-parse', 'HEAD'], cwd);
    const sha = await this.#git(['commit-tree', input.tree, '-p', head, '-m', input.message], cwd, IDENTITY);
    await this.#git(['update-ref', `refs/heads/${branch}`, sha, head], cwd);
    await this.#git(['reset', '-q'], cwd);
    return { sha, branch };
  }

  async push(cwd: string, branch: string, env: Record<string, string> = {}, target: { sha: string; githubRepo: string | null } | null = null): Promise<void> {
    const dev = this.#onDevice(cwd);
    if (dev) {
      if (!target?.githubRepo) throw new ReviewGitError('git-failed', 'This repository is not linked to GitHub: push the branch yourself.');
      return void (await dev.ask({ op: 'push', branch, sha: target.sha, githubRepo: target.githubRepo }));
    }
    await this.#git(['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], cwd, env);
  }

  async originUrl(cwd: string): Promise<string | null> {
    const dev = this.#onDevice(cwd);
    if (dev)
      return dev.ask({ op: 'origin' }).then(
        (r) => r.url ?? null,
        () => null,
      );
    return this.#git(['remote', 'get-url', 'origin'], cwd).then(
      (url) => url || null,
      () => null,
    );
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
