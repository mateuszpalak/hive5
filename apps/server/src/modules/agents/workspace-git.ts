import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { defaultGit, type GitRunner } from './workspace.ts';

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const BRANCH_REF_RE = /^refs\/heads\/(?!.*\.\.)(?!.*\/\/)(?!\/)[A-Za-z0-9._/-]{1,200}(?<![./])$/;
const MAX_GIT_FILE_BYTES = 64 * 1024;
const MAX_PACKED_REFS_BYTES = 32 * 1024 * 1024;
const MAX_ALTERNATE_DEPTH = 5;
const MAX_CONFIG_BYTES = 256 * 1024;
const TRUSTED_ALTERNATES = 'hive-trusted-alternates';
const HIVE_EXCLUDES = ['/.claude/skills/', '/.hive/'];
const MIRROR_ARGS = ['-c', 'core.attributesFile=/dev/null', '-c', 'core.commitGraph=false', '-c', 'core.multiPackIndex=false', '-c', 'pack.useBitmaps=false'];
export const ISOLATED_CONFIG_ENV = { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } as const;

export class WorkspaceGitError extends Error {
  override name = 'WorkspaceGitError';
}

export type CommonDirTrust = (commonDir: string, workspace: string) => boolean | Promise<boolean>;

export interface WorkspaceRepo {
  cwd: string;
  anchor: string;
  commonParts: readonly string[];
  gitParts: readonly string[];
  gitDir: string;
  commonDir: string;
  objectsDir: string;
  mode: 'clone' | 'worktree';
}

export interface WorkspaceHead {
  sha: string | null;
  branch: string | null;
}

const refuse = (message: string): never => {
  throw new WorkspaceGitError(message);
};

const within = (child: string, parent: string): boolean => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep);

const checkPart = (part: string): void => {
  if (!part || part === '.' || part === '..' || part.includes(sep)) refuse('Invalid path inside the workspace repository');
};

async function noSymlinkPath(anchor: string, parts: readonly string[]): Promise<{ path: string; exists: boolean }> {
  let path = anchor;
  for (const [i, part] of parts.entries()) {
    checkPart(part);
    path = join(path, part);
    const info = await lstat(path).catch(() => null);
    if (!info) return { path: join(path, ...parts.slice(i + 1)), exists: false };
    if (info.isSymbolicLink()) refuse(`The workspace repository contains a symbolic link at ${basename(path)}, which Hive5 does not follow`);
  }
  return { path, exists: true };
}

async function readGitFile(anchor: string, parts: readonly string[], max = MAX_GIT_FILE_BYTES): Promise<string | null> {
  const { path, exists } = await noSymlinkPath(anchor, parts);
  if (!exists) return null;
  const info = await lstat(path);
  if (!info.isFile() || info.size > max) refuse(`The workspace file ${basename(path)} is not a plain file of a sensible size`);
  return readFile(path, 'utf8');
}

export async function safeDirFor(anchor: string, parts: readonly string[]): Promise<string> {
  let path = anchor;
  for (const part of parts) {
    checkPart(part);
    path = join(path, part);
    const info = await lstat(path).catch(() => null);
    if (!info) {
      await mkdir(path).catch((err: unknown) => {
        if (!(err instanceof Error && 'code' in err && err.code === 'EEXIST')) throw err;
      });
      continue;
    }
    if (!info.isDirectory()) refuse(`The workspace repository path ${basename(path)} is not a plain directory`);
  }
  const real = await realpath(path);
  if (real !== path || !within(real, anchor)) refuse('A workspace repository directory moved while Hive5 wrote to it');
  return real;
}

async function realDir(path: string, what: string): Promise<string> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory()) refuse(`The workspace ${what} is not a plain directory`);
  return realpath(path);
}

async function checkAlternates(objectsDir: string, allowed: readonly string[], depth = 0): Promise<void> {
  if (depth > MAX_ALTERNATE_DEPTH) refuse('The workspace object store has too many chained alternates');
  if ((await readGitFile(objectsDir, ['info', 'http-alternates'])) !== null) refuse('The workspace object store uses http alternates, which Hive5 does not read');
  const text = await readGitFile(objectsDir, ['info', 'alternates']);
  if (text === null) return;
  for (const line of text.split('\n').map((l) => l.trim())) {
    if (!line || line.startsWith('#')) continue;
    const target = await realpath(isAbsolute(line) ? line : resolve(objectsDir, line)).catch(() => null);
    if (target === null || !allowed.some((dir) => within(target, dir))) return refuse('The workspace object store borrows objects from outside the workspace');
    await checkAlternates(target, allowed, depth + 1);
  }
}

export async function resolveWorkspaceRepo(cwd: string, trustCommonDir: CommonDirTrust | null): Promise<WorkspaceRepo> {
  const root = await realDir(cwd, 'directory');
  const dotGit = join(root, '.git');
  const info = await lstat(dotGit).catch(() => null);
  if (!info) return refuse('The working directory is not a git repository');
  if (info.isDirectory()) {
    if ((await lstat(join(dotGit, 'commondir')).catch(() => null)) !== null) refuse('The workspace .git directory links to another repository');
    const objects = await noSymlinkPath(root, ['.git', 'objects']);
    if (!objects.exists || !(await lstat(objects.path)).isDirectory()) refuse('The workspace object store is not a plain directory');
    await checkAlternates(objects.path, [root]);
    return { cwd: root, anchor: root, commonParts: ['.git'], gitParts: ['.git'], gitDir: dotGit, commonDir: dotGit, objectsDir: objects.path, mode: 'clone' };
  }
  if (!info.isFile()) return refuse('The workspace .git entry is neither a directory nor a file');
  const pointer = /^gitdir: (.+)$/m.exec((await readGitFile(root, ['.git'])) ?? '');
  if (!pointer) return refuse('The workspace .git file does not name a git directory');
  const gitDir = await realDir(resolve(root, pointer[1]!.trim()), 'git directory');
  const commonDir = dirname(dirname(gitDir));
  if (basename(dirname(gitDir)) !== 'worktrees') refuse('The workspace git directory is not a worktree of a known repository');
  const backLink = (await readGitFile(gitDir, ['gitdir']))?.trim();
  if (!backLink || (await realpath(resolve(gitDir, backLink)).catch(() => '')) !== dotGit) refuse('The workspace git directory belongs to another worktree');
  if (!trustCommonDir || !(await trustCommonDir(commonDir, cwd))) refuse('The workspace is a worktree of a repository Hive5 does not manage');
  const objectsDir = await realDir(join(commonDir, 'objects'), 'object store');
  await checkAlternates(objectsDir, [commonDir]);
  return { cwd: root, anchor: commonDir, commonParts: [], gitParts: ['worktrees', basename(gitDir)], gitDir, commonDir, objectsDir, mode: 'worktree' };
}

async function packedRef(repo: WorkspaceRepo, ref: string): Promise<string | null> {
  const text = await readGitFile(repo.anchor, [...repo.commonParts, 'packed-refs'], MAX_PACKED_REFS_BYTES);
  if (!text) return null;
  for (const line of text.split('\n')) {
    const [sha, name] = line.split(' ');
    if (name === ref && sha && SHA_RE.test(sha)) return sha;
  }
  return null;
}

export async function readRef(repo: WorkspaceRepo, ref: string): Promise<string | null> {
  if (!BRANCH_REF_RE.test(ref)) refuse(`Invalid branch reference ${ref}`);
  const loose = (await readGitFile(repo.anchor, [...repo.commonParts, ...ref.split('/')]))?.trim();
  if (loose !== undefined) return SHA_RE.test(loose) ? loose : refuse(`The reference ${ref} is not a commit id`);
  return packedRef(repo, ref);
}

export async function readHead(repo: WorkspaceRepo): Promise<WorkspaceHead> {
  if ((await noSymlinkPath(repo.anchor, [...repo.commonParts, 'reftable'])).exists) refuse('The workspace uses reftable references, which Hive5 does not read');
  const head = ((await readGitFile(repo.anchor, [...repo.gitParts, 'HEAD'])) ?? '').trim();
  if (SHA_RE.test(head)) return { sha: head, branch: null };
  const symbolic = /^ref: (\S+)$/.exec(head);
  if (!symbolic) return refuse('The workspace HEAD is not readable');
  const ref = symbolic[1]!;
  return { sha: await readRef(repo, ref), branch: ref.slice('refs/heads/'.length) };
}

export async function readRepoConfig(repo: WorkspaceRepo): Promise<string | null> {
  return readGitFile(repo.anchor, [...repo.commonParts, 'config'], MAX_CONFIG_BYTES);
}

export async function indexForWrite(repo: WorkspaceRepo): Promise<string> {
  const dir = await safeDirFor(repo.anchor, repo.gitParts);
  const index = join(dir, 'index');
  const info = await lstat(index).catch(() => null);
  if (info && !info.isFile()) refuse('The workspace index is not a plain file');
  return index;
}

export async function packDirForWrite(repo: WorkspaceRepo): Promise<string> {
  return safeDirFor(repo.anchor, [...repo.commonParts, 'objects', 'pack']);
}

export async function writeBranch(repo: WorkspaceRepo, branch: string, sha: string, expected: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  if (!BRANCH_REF_RE.test(ref) || !SHA_RE.test(sha)) refuse('Invalid branch update');
  const parts = ref.split('/');
  const dir = await safeDirFor(repo.anchor, [...repo.commonParts, ...parts.slice(0, -1)]);
  const file = join(dir, parts.at(-1)!);
  const lock = `${file}.lock`;
  const handle = await open(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644).catch(() => refuse(`The branch ${branch} is locked; try again`));
  try {
    if ((await readRef(repo, ref)) !== expected) refuse(`The branch ${branch} moved; review the result again`);
    const existing = await lstat(file).catch(() => null);
    if (existing && !existing.isFile()) refuse(`The branch ${branch} is not a plain reference file`);
    await handle.writeFile(`${sha}\n`);
    await handle.close();
    if ((await realpath(dirname(lock))) !== dir) refuse('A workspace repository directory moved while Hive5 wrote to it');
    await rename(lock, file);
  } catch (err) {
    await handle.close().catch(() => {});
    await rm(lock, { force: true });
    throw err;
  }
}

export function reviewMirrorDir(root: string, realCwd: string): string {
  return join(root, createHash('sha256').update(realCwd).digest('hex').slice(0, 32));
}

export class WorkspaceGit {
  readonly #root: string;
  readonly #git: GitRunner;
  readonly #trust: CommonDirTrust | null;

  constructor(opts: { root: string; git?: GitRunner; trustCommonDir?: CommonDirTrust | null }) {
    this.#root = opts.root;
    this.#git = opts.git ?? defaultGit;
    this.#trust = opts.trustCommonDir ?? null;
  }

  resolve(cwd: string): Promise<WorkspaceRepo> {
    return resolveWorkspaceRepo(cwd, this.#trust);
  }

  async removeMirror(cwd: string): Promise<void> {
    const real = await realpath(cwd).catch(() => resolve(cwd));
    await rm(reviewMirrorDir(this.#root, real), { recursive: true, force: true });
  }

  async mirror(repo: WorkspaceRepo, objectFormat: 'sha1' | 'sha256' = 'sha1'): Promise<string> {
    const dir = reviewMirrorDir(this.#root, repo.cwd);
    if (!(await lstat(join(dir, 'HEAD')).catch(() => null))) {
      await mkdir(this.#root, { recursive: true });
      const tmp = `${dir}.${randomUUID()}`;
      await this.#git(['init', '--bare', '-q', `--object-format=${objectFormat}`, tmp], this.#root, { ...ISOLATED_CONFIG_ENV });
      await this.#git(['config', 'gc.auto', '0'], tmp, { GIT_DIR: tmp, ...ISOLATED_CONFIG_ENV });
      await rename(tmp, dir).catch(async () => rm(tmp, { recursive: true, force: true }));
    }
    const trusted = (await readFile(join(dir, 'info', TRUSTED_ALTERNATES), 'utf8').catch(() => '')).split('\n').filter(Boolean);
    await writeFile(join(dir, 'objects', 'info', 'alternates'), `${[repo.objectsDir, ...trusted].join('\n')}\n`);
    const excludes = (await readGitFile(repo.anchor, [...repo.commonParts, 'info', 'exclude']).catch(() => null)) ?? '';
    await mkdir(join(dir, 'info'), { recursive: true });
    await writeFile(join(dir, 'info', 'exclude'), `${excludes}\n${HIVE_EXCLUDES.join('\n')}\n`);
    return dir;
  }

  async trustBaseObjects(mirror: string, repo: WorkspaceRepo, baseRepo: string): Promise<void> {
    const objects = await realpath(join(baseRepo, '.git', 'objects'));
    const file = join(mirror, 'info', TRUSTED_ALTERNATES);
    const trusted = new Set((await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean));
    if (trusted.has(objects)) return;
    trusted.add(objects);
    await writeFile(file, `${[...trusted].join('\n')}\n`);
    await writeFile(join(mirror, 'objects', 'info', 'alternates'), `${[repo.objectsDir, ...trusted].join('\n')}\n`);
  }

  async baseTip(baseRepo: string, refs: readonly string[]): Promise<string | null> {
    for (const ref of refs) {
      const sha = await this.#git(['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`], baseRepo).catch(() => '');
      if (SHA_RE.test(sha)) return sha;
    }
    return null;
  }

  async run(mirror: string, args: string[], opts: { workTree?: string; index?: string; env?: Record<string, string>; input?: string } = {}): Promise<string> {
    const env: Record<string, string> = {
      ...ISOLATED_CONFIG_ENV,
      GIT_DIR: mirror,
      ...(opts.workTree ? { GIT_WORK_TREE: opts.workTree } : {}),
      ...(opts.index ? { GIT_INDEX_FILE: opts.index } : {}),
      ...opts.env,
    };
    return this.#git([...MIRROR_ARGS, ...args], opts.workTree ?? mirror, env, opts.input);
  }
}
