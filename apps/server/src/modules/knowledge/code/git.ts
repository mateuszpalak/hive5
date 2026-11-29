import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { ProjectSettings } from '@hive/contracts';

const execFileAsync = promisify(execFile);

/**
 * Read-only git access for the code index. The indexer never checks anything out: it fetches the
 * indexed branch into a shallow bare mirror (<HIVE_DATA_DIR>/code-index/<projectId>.git) and reads
 * the committed tree with plumbing (ls-tree, cat-file). A project with `settings.repoPath` (an
 * existing clone on the server) is read in place, without fetching.
 *
 * Repository precedence is the same as for agent workspaces (agents/workspace.ts → repoSource):
 * repoPath → repoUrl → githubRepo → repo mapped in Integracje → GitHub. Private GitHub repos use
 * the org's GitHub token, passed to git through the environment only (never stored).
 */

export type RepoSource = { kind: 'path'; path: string } | { kind: 'url'; url: string; github?: string };

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const BRANCH_RE = /^(?!-)[\w./-]{1,200}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function repoSourceOf(settings: ProjectSettings | Record<string, unknown>, mappedGithubRepo: string | null | undefined): RepoSource | null {
  const s = settings as Record<string, unknown>;
  if (typeof s['repoPath'] === 'string' && s['repoPath'] && isAbsolute(s['repoPath'])) return { kind: 'path', path: s['repoPath'] };
  if (typeof s['repoUrl'] === 'string' && /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(s['repoUrl'])) return { kind: 'url', url: s['repoUrl'] };
  const gh =
    typeof s['githubRepo'] === 'string' && GITHUB_REPO_RE.test(s['githubRepo'])
      ? s['githubRepo']
      : typeof mappedGithubRepo === 'string' && GITHUB_REPO_RE.test(mappedGithubRepo)
        ? mappedGithubRepo
        : null;
  if (gh) return { kind: 'url', url: `https://github.com/${gh}.git`, github: gh };
  return null;
}

/** Stable description of what is indexed — a different key wipes the index of the project. */
export function sourceKey(src: RepoSource, branch: string | null): string {
  const base = src.kind === 'path' ? `path:${src.path}` : src.github ? `github:${src.github}` : `url:${src.url.replace(/\/\/[^@/]+@/, '//')}`;
  return branch ? `${base}@${branch}` : base;
}

/** Human label of a source (UI): owner/name, URL without credentials or the local path. */
export function sourceLabel(src: RepoSource): string {
  if (src.kind === 'path') return src.path;
  return src.github ?? src.url.replace(/\/\/[^@/]+@/, '//');
}

export function validBranch(branch: unknown): string | null {
  return typeof branch === 'string' && BRANCH_RE.test(branch.trim()) && !branch.includes('..') ? branch.trim() : null;
}

/** Per-command git config authenticating https://github.com with the org token. */
function authEnv(src: RepoSource, token: string | null | undefined): Record<string, string> {
  if (!token || src.kind !== 'url' || !src.url.startsWith('https://github.com/')) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}

const baseEnv = (extra: Record<string, string> = {}) => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', ...extra });

async function git(args: string[], cwd: string, env: Record<string, string> = {}, timeout = 5 * 60_000): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, env: baseEnv(env), timeout, maxBuffer: 256 * 1024 * 1024 });
    return stdout;
  } catch (err) {
    const e = err as { stderr?: string; message?: string };
    const msg = (e.stderr || e.message || 'git failed')
      .replace(/AUTHORIZATION: basic \S+/gi, 'AUTHORIZATION: ***')
      .trim()
      .split('\n')
      .slice(-3)
      .join(' ');
    // eslint-disable-next-line preserve-caught-error -- the raw error carries the unredacted AUTHORIZATION header; only the redacted message leaves
    throw new Error(msg.slice(0, 500));
  }
}

export interface TreeEntry {
  path: string;
  sha: string;
  size: number;
}

/** `git ls-tree -r -l -z` → regular files (symlinks and submodules are skipped). */
export function parseLsTree(out: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const rec of out.split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, sha, size] = rec.slice(0, tab).trim().split(/\s+/);
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755') || !sha) continue;
    entries.push({ path: rec.slice(tab + 1), sha, size: Number(size) || 0 });
  }
  return entries;
}

export interface Checkout {
  /** directory git commands run in (bare mirror or the local clone) */
  dir: string;
  branch: string;
  commit: string;
}

export class CodeMirror {
  readonly root: string;
  readonly #locks = new Map<string, Promise<unknown>>();

  constructor(dataDir: string) {
    this.root = join(dataDir, 'code-index');
  }

  mirrorDir(projectId: string): string {
    if (!SAFE_ID.test(projectId)) throw new Error('Niepoprawny identyfikator projektu');
    return join(this.root, `${projectId}.git`);
  }

  async #locked<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.#locks.get(key) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    this.#locks.set(key, next);
    try {
      return await next;
    } finally {
      if (this.#locks.get(key) === next) this.#locks.delete(key);
    }
  }

  /** Default branch of a remote (`ls-remote --symref HEAD`). */
  async #remoteDefaultBranch(src: Extract<RepoSource, { kind: 'url' }>, env: Record<string, string>, cwd: string): Promise<string> {
    const out = await git(['ls-remote', '--symref', src.url, 'HEAD'], cwd, env, 60_000);
    const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(out);
    if (!m) throw new Error('Nie udało się ustalić domyślnej gałęzi repozytorium');
    return m[1]!;
  }

  /**
   * Bring the indexed branch up to date and return its commit. URL sources: shallow fetch into
   * the mirror (depth 1, no tags); path sources: read the local ref.
   */
  async update(projectId: string, src: RepoSource, branch: string | null, token: string | null): Promise<Checkout> {
    if (src.kind === 'path') {
      if (!existsSync(src.path)) throw new Error(`Repozytorium ${src.path} nie istnieje na serwerze`);
      const b = branch ?? (await git(['symbolic-ref', '--short', 'HEAD'], src.path, {}, 30_000)).trim();
      const commit = (await git(['rev-parse', '--verify', `${b}^{commit}`], src.path, {}, 30_000)).trim();
      return { dir: src.path, branch: b, commit };
    }
    const dir = this.mirrorDir(projectId);
    const env = authEnv(src, token);
    return this.#locked(dir, async () => {
      await mkdir(this.root, { recursive: true });
      if (!existsSync(join(dir, 'HEAD'))) await git(['init', '--bare', '--quiet', dir], this.root);
      const b = branch ?? (await this.#remoteDefaultBranch(src, env, dir));
      const before = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], dir).catch(() => '')).trim();
      await git(['fetch', '--quiet', '--no-tags', '--depth', '1', '--force', src.url, `+refs/heads/${b}:refs/heads/${b}`], dir, env);
      const commit = (await git(['rev-parse', '--verify', `refs/heads/${b}^{commit}`], dir)).trim();
      if (before && before !== commit) {
        // drop the previous tip's objects so the mirror stays one commit deep
        await git(['gc', '--quiet', '--prune=now'], dir).catch(() => '');
      }
      return { dir, branch: b, commit };
    });
  }

  /** Head of the remote branch without fetching (cheap scheduled check); null when unknown. */
  async remoteHead(src: RepoSource, branch: string, token: string | null): Promise<string | null> {
    if (src.kind === 'path') return (await git(['rev-parse', '--verify', `${branch}^{commit}`], src.path, {}, 30_000).catch(() => '')).trim() || null;
    await mkdir(this.root, { recursive: true });
    const out = await git(['ls-remote', src.url, `refs/heads/${branch}`], this.root, authEnv(src, token), 60_000).catch(() => '');
    return out.split(/\s+/)[0] || null;
  }

  async listTree(dir: string, commit: string): Promise<TreeEntry[]> {
    return parseLsTree(await git(['ls-tree', '-r', '-l', '-z', '--full-tree', commit], dir));
  }

  /** Stream blob contents (`cat-file --batch`), in the order given. Missing blobs are skipped. */
  async *readBlobs(dir: string, shas: string[]): AsyncGenerator<{ sha: string; data: Buffer }> {
    if (shas.length === 0) return;
    const proc = spawn('git', ['cat-file', '--batch'], { cwd: dir, env: baseEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    const exited = new Promise<void>((resolve) => proc.once('close', () => resolve()));
    proc.stdin.on('error', () => {});
    proc.stdin.end(shas.join('\n') + '\n');
    let buf: Buffer = Buffer.alloc(0);
    try {
      for await (const chunk of proc.stdout as AsyncIterable<Buffer>) {
        buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
        for (;;) {
          const nl = buf.indexOf(0x0a);
          if (nl < 0) break;
          const header = buf.subarray(0, nl).toString('utf8');
          const [sha, type, sizeRaw] = header.split(' ');
          if (type === 'missing' || !sizeRaw) {
            buf = buf.subarray(nl + 1);
            continue;
          }
          const size = Number(sizeRaw);
          if (buf.length < nl + 1 + size + 1) break;
          const data = Buffer.from(buf.subarray(nl + 1, nl + 1 + size));
          buf = buf.subarray(nl + 1 + size + 1);
          if (type === 'blob') yield { sha: sha!, data };
        }
      }
    } finally {
      if (proc.exitCode === null) proc.kill();
      await exited;
    }
  }

  /** One file at a commit (null when it is not there). */
  async readFile(dir: string, commit: string, path: string): Promise<Buffer | null> {
    try {
      const { stdout } = await execFileAsync('git', ['cat-file', 'blob', `${commit}:${path}`], { cwd: dir, env: baseEnv(), encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: 60_000 });
      return stdout as unknown as Buffer;
    } catch {
      return null;
    }
  }

  async remove(projectId: string): Promise<void> {
    await rm(this.mirrorDir(projectId), { recursive: true, force: true });
  }
}
