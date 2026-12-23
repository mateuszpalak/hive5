import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, rm } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import type { ProjectRepo } from '@hive/contracts';
import { createKeyedLock, gitEnv, HARDENED_GIT_ARGS, resolveGitRemote, resolveLocalRepo, type GitRemote, type RepoSourcePolicy } from '../../../sdk.ts';

const execFileAsync = promisify(execFile);

export type RepoSource = { kind: 'path'; path: string } | { kind: 'url'; url: string; github?: string };

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;
const BRANCH_RE = /^(?!-)[\w./-]{1,200}$/;
const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function repoSourceOf(repo: Pick<ProjectRepo, 'sourceKind' | 'source'>): RepoSource | null {
  const source = repo.source.trim();
  if (repo.sourceKind === 'path') return source && isAbsolute(source) && !source.split('/').includes('..') ? { kind: 'path', path: source } : null;
  if (repo.sourceKind === 'url') return /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(source) ? { kind: 'url', url: source } : null;
  return GITHUB_REPO_RE.test(source) ? { kind: 'url', url: `https://github.com/${source}.git`, github: source } : null;
}

export function sourceKey(src: RepoSource, branch: string | null): string {
  const base = src.kind === 'path' ? `path:${src.path}` : src.github ? `github:${src.github}` : `url:${src.url.replace(/\/\/[^@/]+@/, '//')}`;
  return branch ? `${base}@${branch}` : base;
}

export function sourceLabel(src: RepoSource): string {
  if (src.kind === 'path') return src.path;
  return src.github ?? src.url.replace(/\/\/[^@/]+@/, '//');
}

export function validBranch(branch: unknown): string | null {
  return typeof branch === 'string' && BRANCH_RE.test(branch.trim()) && !branch.includes('..') ? branch.trim() : null;
}

function authEnv(src: RepoSource, token: string | null | undefined): Record<string, string> {
  if (!token || src.kind !== 'url' || !src.url.startsWith('https://github.com/')) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}

const baseEnv = (extra: Record<string, string> = {}) => gitEnv({ GIT_SSH_COMMAND: 'ssh -o BatchMode=yes', ...extra });

async function git(args: string[], cwd: string, env: Record<string, string> = {}, timeout = 5 * 60_000): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', [...HARDENED_GIT_ARGS, ...args], { cwd, env: baseEnv(env), timeout, maxBuffer: 256 * 1024 * 1024 });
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
  dir: string;
  branch: string;
  commit: string;
}

export class CodeMirror {
  readonly root: string;
  readonly #locks = createKeyedLock();
  readonly #sources: RepoSourcePolicy;

  constructor(sources: RepoSourcePolicy) {
    this.root = join(sources.dataDir, 'code-index');
    this.#sources = sources;
  }

  localDir(path: string): Promise<string> {
    return resolveLocalRepo(this.#sources, path);
  }

  mirrorDir(repoId: string): string {
    if (!SAFE_ID.test(repoId)) throw new Error('Invalid repository identifier');
    return join(this.root, `${repoId}.git`);
  }

  async adopt(fromId: string, toId: string): Promise<boolean> {
    const from = this.mirrorDir(fromId);
    const to = this.mirrorDir(toId);
    if (fromId === toId || !existsSync(from) || existsSync(to)) return false;
    await rename(from, to);
    return true;
  }

  async prune(keep: ReadonlySet<string>): Promise<number> {
    let names: string[];
    try {
      names = await readdir(this.root);
    } catch {
      return 0;
    }
    let removed = 0;
    for (const name of names) {
      const m = /^(.+)\.git$/.exec(name);
      if (!m || !SAFE_ID.test(m[1]!) || keep.has(m[1]!)) continue;
      await rm(join(this.root, name), { recursive: true, force: true }).catch(() => {});
      removed += 1;
    }
    return removed;
  }

  async #remoteDefaultBranch(remote: GitRemote, env: Record<string, string>, cwd: string): Promise<string> {
    const out = await git([...remote.gitArgs, 'ls-remote', '--symref', remote.url, 'HEAD'], cwd, env, 60_000);
    const m = /^ref: refs\/heads\/(\S+)\s+HEAD/m.exec(out);
    if (!m) throw new Error('Could not find the default branch of the repository');
    return m[1]!;
  }

  async update(repoId: string, src: RepoSource, branch: string | null, token: string | null): Promise<Checkout> {
    if (src.kind === 'path') {
      const local = await this.localDir(src.path);
      const b = branch ?? (await git(['symbolic-ref', '--short', 'HEAD'], local, {}, 30_000)).trim();
      const commit = (await git(['rev-parse', '--verify', `${b}^{commit}`], local, {}, 30_000)).trim();
      return { dir: local, branch: b, commit };
    }
    const dir = this.mirrorDir(repoId);
    const remote = await resolveGitRemote(this.#sources, src.url);
    const env = { ...authEnv(src, token), ...remote.env };
    return this.#locks.run(dir, async () => {
      await mkdir(this.root, { recursive: true });
      if (!existsSync(join(dir, 'HEAD'))) await git(['init', '--bare', '--quiet', dir], this.root);
      const b = branch ?? (await this.#remoteDefaultBranch(remote, env, dir));
      const before = (await git(['rev-parse', '--verify', '--quiet', `refs/heads/${b}`], dir).catch(() => '')).trim();
      await git([...remote.gitArgs, 'fetch', '--quiet', '--no-tags', '--depth', '1', '--force', remote.url, `+refs/heads/${b}:refs/heads/${b}`], dir, env);
      const commit = (await git(['rev-parse', '--verify', `refs/heads/${b}^{commit}`], dir)).trim();
      if (before && before !== commit) {
        await git(['gc', '--quiet', '--prune=now'], dir).catch(() => '');
      }
      return { dir, branch: b, commit };
    });
  }

  async remoteHead(src: RepoSource, branch: string, token: string | null): Promise<string | null> {
    try {
      if (src.kind === 'path') return (await git(['rev-parse', '--verify', `${branch}^{commit}`], await this.localDir(src.path), {}, 30_000)).trim() || null;
      const remote = await resolveGitRemote(this.#sources, src.url);
      await mkdir(this.root, { recursive: true });
      const out = await git([...remote.gitArgs, 'ls-remote', remote.url, `refs/heads/${branch}`], this.root, { ...authEnv(src, token), ...remote.env }, 60_000);
      return out.split(/\s+/)[0] || null;
    } catch {
      return null;
    }
  }

  async listTree(dir: string, commit: string): Promise<TreeEntry[]> {
    return parseLsTree(await git(['ls-tree', '-r', '-l', '-z', '--full-tree', commit], dir));
  }

  async *readBlobs(dir: string, shas: string[]): AsyncGenerator<{ sha: string; data: Buffer }> {
    if (shas.length === 0) return;
    const proc = spawn('git', [...HARDENED_GIT_ARGS, 'cat-file', '--batch'], { cwd: dir, env: baseEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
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

  async readFile(dir: string, commit: string, path: string): Promise<Buffer | null> {
    try {
      const { stdout } = await execFileAsync('git', [...HARDENED_GIT_ARGS, 'cat-file', 'blob', `${commit}:${path}`], {
        cwd: dir,
        env: baseEnv(),
        encoding: 'buffer',
        maxBuffer: 64 * 1024 * 1024,
        timeout: 60_000,
      });
      return stdout;
    } catch {
      return null;
    }
  }

  async remove(repoId: string): Promise<void> {
    await rm(this.mirrorDir(repoId), { recursive: true, force: true });
  }
}
