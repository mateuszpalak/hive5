import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { defaultGit, type GitRunner } from './workspace.ts';

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const BRANCH_REF_RE = /^refs\/heads\/(?!.*\.\.)(?!.*\/\/)(?!\/)[A-Za-z0-9._/-]{1,200}(?<![./])$/;
const MAX_GIT_FILE_BYTES = 64 * 1024;
const MAX_PACKED_REFS_BYTES = 32 * 1024 * 1024;
const HIVE_EXCLUDES = ['/.claude/skills/', '/.hive/'];

export class WorkspaceGitError extends Error {
  override name = 'WorkspaceGitError';
}

export type CommonDirTrust = (commonDir: string) => boolean | Promise<boolean>;

export interface WorkspaceRepo {
  cwd: string;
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

async function realDir(path: string, what: string): Promise<string> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory()) refuse(`The workspace ${what} is not a plain directory`);
  return realpath(path);
}

async function smallFile(path: string, max = MAX_GIT_FILE_BYTES): Promise<string | null> {
  const info = await lstat(path).catch(() => null);
  if (!info) return null;
  if (!info.isFile() || info.size > max) refuse(`The workspace file ${basename(path)} is not a plain file of a sensible size`);
  return readFile(path, 'utf8');
}

export async function resolveWorkspaceRepo(cwd: string, trustCommonDir: CommonDirTrust | null): Promise<WorkspaceRepo> {
  const root = await realDir(cwd, 'directory');
  const dotGit = join(root, '.git');
  const info = await lstat(dotGit).catch(() => null);
  if (!info) return refuse('The working directory is not a git repository');
  if (info.isDirectory()) {
    if ((await lstat(join(dotGit, 'commondir')).catch(() => null)) !== null) refuse('The workspace .git directory links to another repository');
    const gitDir = await realpath(dotGit);
    if (!within(gitDir, root)) refuse('The workspace .git directory is outside the workspace');
    const objectsDir = await realDir(join(gitDir, 'objects'), 'object store');
    if (!within(objectsDir, gitDir)) refuse('The workspace object store is outside the workspace');
    return { cwd: root, gitDir, commonDir: gitDir, objectsDir, mode: 'clone' };
  }
  if (!info.isFile()) return refuse('The workspace .git entry is neither a directory nor a file');
  const pointer = /^gitdir: (.+)$/m.exec((await smallFile(dotGit)) ?? '');
  if (!pointer) return refuse('The workspace .git file does not name a git directory');
  const gitDir = await realDir(resolve(root, pointer[1]!.trim()), 'git directory');
  const commonDir = dirname(dirname(gitDir));
  if (basename(dirname(gitDir)) !== 'worktrees') refuse('The workspace git directory is not a worktree of a known repository');
  const backLink = (await smallFile(join(gitDir, 'gitdir')))?.trim();
  if (!backLink || (await realpath(resolve(gitDir, backLink)).catch(() => '')) !== dotGit) refuse('The workspace git directory belongs to another worktree');
  if (!trustCommonDir || !(await trustCommonDir(commonDir))) refuse('The workspace is a worktree of a repository Hive5 does not manage');
  const objectsDir = await realDir(join(commonDir, 'objects'), 'object store');
  return { cwd: root, gitDir, commonDir, objectsDir, mode: 'worktree' };
}

async function packedRef(commonDir: string, ref: string): Promise<string | null> {
  const text = await smallFile(join(commonDir, 'packed-refs'), MAX_PACKED_REFS_BYTES);
  if (!text) return null;
  for (const line of text.split('\n')) {
    const [sha, name] = line.split(' ');
    if (name === ref && sha && SHA_RE.test(sha)) return sha;
  }
  return null;
}

export async function readRef(repo: WorkspaceRepo, ref: string): Promise<string | null> {
  if (!BRANCH_REF_RE.test(ref)) refuse(`Invalid branch reference ${ref}`);
  const loose = (await smallFile(join(repo.commonDir, ...ref.split('/'))))?.trim();
  if (loose !== undefined) return SHA_RE.test(loose) ? loose : refuse(`The reference ${ref} is not a commit id`);
  return packedRef(repo.commonDir, ref);
}

export async function readHead(repo: WorkspaceRepo): Promise<WorkspaceHead> {
  if ((await lstat(join(repo.commonDir, 'reftable')).catch(() => null)) !== null) refuse('The workspace uses reftable references, which Hive5 does not read');
  const head = ((await smallFile(join(repo.gitDir, 'HEAD'))) ?? '').trim();
  if (SHA_RE.test(head)) return { sha: head, branch: null };
  const symbolic = /^ref: (\S+)$/.exec(head);
  if (!symbolic) return refuse('The workspace HEAD is not readable');
  const ref = symbolic[1]!;
  return { sha: await readRef(repo, ref), branch: ref.slice('refs/heads/'.length) };
}

export async function writeBranch(repo: WorkspaceRepo, branch: string, sha: string, expected: string): Promise<void> {
  const ref = `refs/heads/${branch}`;
  if (!BRANCH_REF_RE.test(ref) || !SHA_RE.test(sha)) refuse('Invalid branch update');
  const file = join(repo.commonDir, ...ref.split('/'));
  if (!within(resolve(file), repo.commonDir)) refuse('Invalid branch path');
  await mkdir(dirname(file), { recursive: true });
  const lock = `${file}.lock`;
  const handle = await open(lock, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644).catch(() => refuse(`The branch ${branch} is locked; try again`));
  try {
    if ((await readRef(repo, ref)) !== expected) refuse(`The branch ${branch} moved; review the result again`);
    await handle.writeFile(`${sha}\n`);
    await handle.close();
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

  async mirror(repo: WorkspaceRepo, objectFormat: 'sha1' | 'sha256' = 'sha1'): Promise<string> {
    const dir = reviewMirrorDir(this.#root, repo.cwd);
    if (!(await lstat(join(dir, 'HEAD')).catch(() => null))) {
      await mkdir(this.#root, { recursive: true });
      const tmp = `${dir}.${randomUUID()}`;
      await this.#git(['init', '--bare', '-q', `--object-format=${objectFormat}`, tmp], this.#root);
      await this.#git(['config', 'gc.auto', '0'], tmp, { GIT_DIR: tmp });
      await rename(tmp, dir).catch(async () => rm(tmp, { recursive: true, force: true }));
    }
    await writeFile(join(dir, 'objects', 'info', 'alternates'), `${repo.objectsDir}\n`);
    const excludes = (await smallFile(join(repo.commonDir, 'info', 'exclude')).catch(() => null)) ?? '';
    await mkdir(join(dir, 'info'), { recursive: true });
    await writeFile(join(dir, 'info', 'exclude'), `${excludes}\n${HIVE_EXCLUDES.join('\n')}\n`);
    return dir;
  }

  async run(mirror: string, args: string[], opts: { workTree?: string; index?: string; env?: Record<string, string>; input?: string } = {}): Promise<string> {
    const env: Record<string, string> = { GIT_DIR: mirror, ...(opts.workTree ? { GIT_WORK_TREE: opts.workTree } : {}), ...(opts.index ? { GIT_INDEX_FILE: opts.index } : {}), ...opts.env };
    return this.#git(['-c', 'core.attributesFile=/dev/null', ...args], opts.workTree ?? mirror, env, opts.input);
  }
}
