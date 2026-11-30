import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiffHunk, DiffLine, ResultFileChange, ResultFileChangeKind, ResultFileDiff } from '@hive/contracts';
import { defaultGit, type GitRunner } from './workspace.ts';

/**
 * Git plumbing of result reviews (PLQ-429). Nothing here touches the agent's branch, index or
 * files: a snapshot is the worktree written into a temporary index (`git add -A` honours
 * .gitignore and info/exclude) and turned into a commit that only a hidden ref points to.
 * Paths hidden with `skip-worktree` (the neutralised Claude settings) keep their HEAD content.
 * Diffs run with `--no-ext-diff --no-textconv` so repository config cannot run programs.
 */

const IDENTITY = { GIT_AUTHOR_NAME: 'Hive5', GIT_AUTHOR_EMAIL: 'hive5@localhost', GIT_COMMITTER_NAME: 'Hive5', GIT_COMMITTER_EMAIL: 'hive5@localhost' } as const;
const SAFE_DIFF = ['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '-M'] as const;
const SHA_RE = /^[0-9a-f]{40,64}$/;

export const MAX_DIFF_FILES = 300;
export const MAX_FILE_PATCH_BYTES = 256 * 1024;
export const MAX_TOTAL_PATCH_BYTES = 2 * 1024 * 1024;

export interface WorktreeSnapshot {
  /** HEAD of the worktree when the snapshot was taken */
  head: string;
  tree: string;
}

export class ReviewGitError extends Error {
  readonly code: 'not-a-repository' | 'missing-commit' | 'git-failed';
  constructor(code: ReviewGitError['code'], message: string) {
    super(message);
    this.code = code;
  }
}

export const resultRef = (reviewId: string, name: string): string => `refs/hive/results/${reviewId}/${name}`;

export class ReviewGit {
  readonly #git: GitRunner;

  constructor(git: GitRunner = defaultGit) {
    this.#git = git;
  }

  isRepository(cwd: string): boolean {
    return existsSync(join(cwd, '.git'));
  }

  async snapshot(cwd: string): Promise<WorktreeSnapshot> {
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

  /** A commit of `tree` on top of `parent`, pinned by `ref` (kept out of every branch). */
  async commit(cwd: string, input: { tree: string; parent: string; message: string; ref: string }): Promise<string> {
    const sha = await this.#git(['commit-tree', input.tree, '-p', input.parent, '-m', input.message], cwd, IDENTITY);
    await this.#git(['update-ref', input.ref, sha], cwd);
    return sha;
  }

  async updateRef(cwd: string, ref: string, sha: string): Promise<void> {
    await this.#git(['update-ref', ref, sha], cwd);
  }

  async deleteRef(cwd: string, ref: string): Promise<void> {
    await this.#git(['update-ref', '-d', ref], cwd);
  }

  async branchOf(cwd: string): Promise<string | null> {
    return this.#git(['symbolic-ref', '--short', 'HEAD'], cwd).then(
      (b) => b || null,
      () => null,
    );
  }

  async treeOf(cwd: string, commit: string): Promise<string> {
    return this.#git(['rev-parse', `${commit}^{tree}`], cwd);
  }

  async hasCommit(cwd: string, sha: string): Promise<boolean> {
    if (!SHA_RE.test(sha)) return false;
    return this.#git(['cat-file', '-e', `${sha}^{commit}`], cwd).then(
      () => true,
      () => false,
    );
  }

  async files(cwd: string, from: string, to: string): Promise<ResultFileChange[]> {
    const [numstat, status] = await Promise.all([this.#git([...SAFE_DIFF, '--numstat', '-z', from, to], cwd), this.#git([...SAFE_DIFF, '--name-status', '-z', from, to], cwd)]);
    return mergeFileLists(parseNameStatus(status), parseNumstat(numstat)).slice(0, MAX_DIFF_FILES);
  }

  async diff(cwd: string, from: string, to: string): Promise<{ files: ResultFileDiff[]; truncated: boolean }> {
    const files = await this.files(cwd, from, to);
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
      const patch = await this.#git([...SAFE_DIFF, '-U3', from, to, '--', ...paths], cwd).catch(() => '');
      if (patch.length > MAX_FILE_PATCH_BYTES) {
        out.push({ ...file, hunks: [], tooLarge: true });
        continue;
      }
      total += patch.length;
      out.push({ ...file, hunks: parseHunks(patch), tooLarge: false });
    }
    return { files: out, truncated: truncated || out.length < files.length };
  }

  /** PLQ-431: the hunks of one path between two tree-ishes (commits or trees); `null` when it is too large. */
  async pathHunks(cwd: string, from: string, to: string, path: string): Promise<DiffHunk[] | null> {
    const patch = await this.#git([...SAFE_DIFF, '-U3', from, to, '--', path], cwd);
    return patch.length > MAX_FILE_PATCH_BYTES ? null : parseHunks(patch);
  }

  /**
   * Make `tree` the next commit of the worktree's branch (the accepted version): the branch moves,
   * the index follows, the files on disk are already that tree.
   */
  async commitToBranch(cwd: string, input: { tree: string; message: string }): Promise<{ sha: string; branch: string }> {
    const branch = await this.#git(['symbolic-ref', '--short', 'HEAD'], cwd).catch(() => {
      throw new ReviewGitError('git-failed', 'The working directory is not on a branch');
    });
    const head = await this.#git(['rev-parse', 'HEAD'], cwd);
    const sha = await this.#git(['commit-tree', input.tree, '-p', head, '-m', input.message], cwd, IDENTITY);
    await this.#git(['update-ref', `refs/heads/${branch}`, sha, head], cwd);
    await this.#git(['reset', '-q'], cwd);
    return { sha, branch };
  }

  async push(cwd: string, branch: string, env: Record<string, string> = {}): Promise<void> {
    await this.#git(['push', 'origin', `refs/heads/${branch}:refs/heads/${branch}`], cwd, env);
  }

  async originUrl(cwd: string): Promise<string | null> {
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

/** `--numstat -z`: "<add>\t<del>\t<path>\0" or, for renames, "<add>\t<del>\t\0<old>\0<new>\0". */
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

/** Hunks of one file's unified patch (the header lines before the first `@@` are skipped). */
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
