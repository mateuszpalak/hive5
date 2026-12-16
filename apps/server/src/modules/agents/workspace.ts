import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import type { Id, Project, ProjectRepo } from '@hive/contracts';
import { createKeyedLock, gitEnv, HARDENED_GIT_ARGS } from '../../sdk.ts';
import { GITHUB_CREDENTIAL_HELPER, UnsafeGitConfigError, unsafeRepoConfigKeys } from './git-config-guard.ts';

const execFileAsync = promisify(execFile);

export interface WorkspaceInfo {
  cwd: string;
  kind: 'worktree' | 'scratch' | 'custom';
  branch: string | null;
  note?: string;
  env?: Record<string, string>;
  repoId?: Id;
}

export type GitRunner = (args: string[], cwd: string, env?: Record<string, string>) => Promise<string>;

const GIT_TIMEOUT_MS = 5 * 60_000;
const GIT_MAX_OUTPUT_BYTES = 16 * 1024 * 1024;
const CONFIG_LIST_TIMEOUT_MS = 30_000;

async function repoConfigList(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', [...HARDENED_GIT_ARGS, 'config', '--list', '--null', '--show-scope'], {
      cwd,
      env: gitEnv(),
      timeout: CONFIG_LIST_TIMEOUT_MS,
      maxBuffer: GIT_MAX_OUTPUT_BYTES,
    });
    return stdout;
  } catch {
    return null;
  }
}

export const defaultGit: GitRunner = async (args, cwd, env = {}) => {
  const config = await repoConfigList(cwd);
  const unsafe = config === null ? [] : unsafeRepoConfigKeys(config);
  if (unsafe.length) throw new UnsafeGitConfigError(unsafe);
  const { stdout } = await execFileAsync('git', [...HARDENED_GIT_ARGS, ...args], { cwd, env: gitEnv(env), timeout: GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_OUTPUT_BYTES });
  return stdout.trim();
};

export interface GitHubAccess {
  repo?: string | null;
  token?: string | null;
}

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;

export function githubAuthEnv(token: string | null | undefined): Record<string, string> {
  if (!token) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}

export { GITHUB_CREDENTIAL_HELPER } from './git-config-guard.ts';

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;
const UUID_SEGMENT = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';
const CHECKOUT_PATH = new RegExp(`^(?:users/${UUID_SEGMENT}/)?(?:runs/)?${UUID_SEGMENT}$`);

export function taskBranchName(task: { id: Id; number?: number | null }): string {
  return task.number ? `hive/task-${task.number}` : `hive/task-${task.id.slice(0, 8)}`;
}

export function repoSource(project: Pick<Project, 'settings'>, github: GitHubAccess = {}): { kind: 'path'; path: string } | { kind: 'url'; url: string } | null {
  const s = project.settings ?? {};
  if (typeof s['repoPath'] === 'string' && s['repoPath'] && isAbsolute(s['repoPath'])) return { kind: 'path', path: s['repoPath'] };
  if (typeof s['repoUrl'] === 'string' && /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(s['repoUrl'])) return { kind: 'url', url: s['repoUrl'] };
  if (typeof s.githubRepo === 'string' && GITHUB_REPO_RE.test(s.githubRepo)) return { kind: 'url', url: `https://github.com/${s.githubRepo}.git` };
  if (typeof github.repo === 'string' && GITHUB_REPO_RE.test(github.repo)) return { kind: 'url', url: `https://github.com/${github.repo}.git` };
  return null;
}

export function projectRepoSource(repo: Pick<ProjectRepo, 'sourceKind' | 'source'>): { kind: 'path'; path: string } | { kind: 'url'; url: string } | null {
  if (repo.sourceKind === 'path') return isAbsolute(repo.source) ? { kind: 'path', path: repo.source } : null;
  if (repo.sourceKind === 'url') return /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(repo.source) ? { kind: 'url', url: repo.source } : null;
  return GITHUB_REPO_RE.test(repo.source) ? { kind: 'url', url: `https://github.com/${repo.source}.git` } : null;
}

export function runBranchName(runId: Id): string {
  return `hive/run-${runId.slice(0, 8)}`;
}

type RepoSource = { kind: 'path'; path: string } | { kind: 'url'; url: string };

interface CheckoutInput {
  project: Pick<Project, 'id' | 'settings'>;
  repo?: Pick<ProjectRepo, 'id' | 'sourceKind' | 'source' | 'defaultBranch'> | null;
  github?: GitHubAccess;
  owner?: Id;
}

export class WorkspaceManager {
  readonly root: string;
  readonly reposRoot: string;
  readonly #git: GitRunner;
  readonly #locks = createKeyedLock();

  constructor(opts: { dataDir: string; git?: GitRunner }) {
    this.root = join(opts.dataDir, 'workspaces');
    this.reposRoot = join(opts.dataDir, 'repos');
    this.#git = opts.git ?? defaultGit;
  }

  async scratch(agentId: Id, owner?: Id): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(agentId)) throw new Error('Invalid agent identifier');
    if (owner !== undefined && !SAFE_ID.test(owner)) throw new Error('Invalid user identifier');
    const cwd = owner ? join(this.root, 'agents', agentId, 'users', owner) : join(this.root, 'agents', agentId);
    await mkdir(cwd, { recursive: true });
    return { cwd, kind: 'scratch', branch: null };
  }

  async repoFor(project: Pick<Project, 'id' | 'settings'>, github: GitHubAccess = {}): Promise<string> {
    const src = repoSource(project, github);
    if (!src) throw new Error('The project has no configured repository. Add one in Settings → Projects → Repositories');
    if (!SAFE_ID.test(project.id)) throw new Error('Invalid project identifier');
    return this.#base(src, join(this.reposRoot, project.id), github);
  }

  async repoForRepo(repo: Pick<ProjectRepo, 'id' | 'projectId' | 'sourceKind' | 'source'>, github: GitHubAccess = {}): Promise<string> {
    const src = projectRepoSource(repo);
    if (!src) throw new Error(`Repository ${repo.source} has an invalid source`);
    if (!SAFE_ID.test(repo.id) || !SAFE_ID.test(repo.projectId)) throw new Error('Invalid repository identifier');
    let dir = join(this.reposRoot, repo.id);
    const legacy = join(this.reposRoot, repo.projectId);
    if (src.kind === 'url' && !existsSync(join(dir, '.git')) && existsSync(join(legacy, '.git'))) {
      const origin = await this.#git(['remote', 'get-url', 'origin'], legacy).catch(() => '');
      if (origin === src.url) dir = legacy;
    }
    return this.#base(src, dir, github);
  }

  async #base(src: RepoSource, dir: string, github: GitHubAccess): Promise<string> {
    const auth = src.kind === 'url' && src.url.startsWith('https://github.com/') ? githubAuthEnv(github.token) : {};
    if (src.kind === 'path') {
      if (!existsSync(src.path)) throw new Error(`Repository ${src.path} does not exist`);
      return src.path;
    }
    return this.#locks.run(dir, async () => {
      if (existsSync(join(dir, '.git'))) {
        await this.#git(['fetch', '--prune', 'origin'], dir, auth).catch(() => '');
      } else {
        await mkdir(this.reposRoot, { recursive: true });
        await this.#git(['clone', '--no-tags', src.url, dir], this.reposRoot, auth);
      }
      if (github.token && src.url.startsWith('https://github.com/')) {
        await this.#git(['config', '--local', 'credential.https://github.com.helper', GITHUB_CREDENTIAL_HELPER], dir).catch(() => '');
      }
      return dir;
    });
  }

  async forTask(input: CheckoutInput & { task: { id: Id; number?: number | null } }): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.task.id)) throw new Error('Invalid task identifier');
    const branch = taskBranchName(input.task);
    if (input.owner !== undefined) return this.#clone({ ...input, owner: input.owner }, join(this.root, 'users', input.owner, input.task.id), branch);
    return this.#worktree(input, join(this.root, input.task.id), branch);
  }

  async forRun(input: CheckoutInput & { runId: Id; repo: NonNullable<CheckoutInput['repo']> }): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.runId)) throw new Error('Invalid run identifier');
    const branch = runBranchName(input.runId);
    if (input.owner !== undefined) return this.#clone({ ...input, owner: input.owner }, join(this.root, 'users', input.owner, 'runs', input.runId), branch);
    return this.#worktree(input, join(this.root, 'runs', input.runId), branch);
  }

  async #baseFor(input: CheckoutInput): Promise<{ repo: string; src: RepoSource | null; defaultBranch: string | undefined }> {
    const github = input.github ?? {};
    if (input.repo) {
      const repo = await this.repoForRepo({ ...input.repo, projectId: input.project.id }, github);
      return { repo, src: projectRepoSource(input.repo), defaultBranch: input.repo.defaultBranch ?? undefined };
    }
    const repo = await this.repoFor(input.project, github);
    return { repo, src: repoSource(input.project, github), defaultBranch: input.project.settings?.defaultBranch };
  }

  async #commonDir(dir: string): Promise<string | null> {
    const out = await this.#git(['rev-parse', '--git-common-dir'], dir).catch(() => null);
    return out ? resolve(dir, out) : null;
  }

  async #worktree(input: CheckoutInput, cwd: string, branch: string): Promise<WorkspaceInfo> {
    const github = input.github ?? {};
    const { repo, defaultBranch } = await this.#baseFor(input);
    const env = github.token ? { HIVE_GIT_TOKEN: github.token } : undefined;
    return this.#locks.run(repo, async () => {
      if (existsSync(join(cwd, '.git'))) {
        const [mine, theirs] = await Promise.all([this.#commonDir(cwd), this.#commonDir(repo)]);
        if (mine && theirs && mine !== theirs) throw new Error('the task worktree belongs to a different repository than the chosen one');
        const current = (await this.#git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd).catch(() => branch)) || branch;
        return { cwd, kind: 'worktree', branch: current, ...(env ? { env } : {}) };
      }
      await mkdir(dirname(cwd), { recursive: true });
      const base = await this.#baseRef(repo, defaultBranch);
      const branchExists = await this.#git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo).then(
        () => true,
        () => false,
      );
      await this.#git(branchExists ? ['worktree', 'add', cwd, branch] : ['worktree', 'add', '-b', branch, cwd, base], repo);
      await this.#excludeHiveFiles(repo);
      return { cwd, kind: 'worktree', branch, ...(env ? { env } : {}) };
    });
  }

  async #clone(input: CheckoutInput & { owner: Id }, cwd: string, branch: string): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.owner)) throw new Error('Invalid user identifier');
    const github = input.github ?? {};
    const { repo, src, defaultBranch } = await this.#baseFor(input);
    const env = github.token ? { HIVE_GIT_TOKEN: github.token } : undefined;
    const upstream = src?.kind === 'url' ? src.url : null;
    return this.#locks.run(repo, async () => {
      if (existsSync(join(cwd, '.git'))) {
        if (upstream) {
          const origin = await this.#git(['remote', 'get-url', 'origin'], cwd).catch(() => null);
          if (origin !== null && origin !== upstream) throw new Error('the task copy belongs to a different repository than the chosen one');
        }
        const current = (await this.#git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd).catch(() => branch)) || branch;
        return { cwd, kind: 'worktree', branch: current, ...(env ? { env } : {}) };
      }
      await mkdir(dirname(cwd), { recursive: true });
      const base = await this.#baseRef(repo, defaultBranch);
      await this.#git(['clone', '--no-local', '--no-tags', '--no-checkout', repo, cwd], this.root);
      if (upstream) await this.#git(['remote', 'set-url', 'origin', upstream], cwd);
      else await this.#git(['remote', 'remove', 'origin'], cwd).catch(() => '');
      if (github.token && upstream?.startsWith('https://github.com/')) {
        await this.#git(['config', '--local', 'credential.https://github.com.helper', GITHUB_CREDENTIAL_HELPER], cwd);
      }
      const baseCommit = await this.#git(['rev-parse', `${base}^{commit}`], repo);
      const branchExists = await this.#git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo).then(
        () => true,
        () => false,
      );
      const start = branchExists ? await this.#git(['rev-parse', `refs/heads/${branch}^{commit}`], repo) : baseCommit;
      await this.#git(['checkout', '-B', branch, start], cwd);
      await this.#excludeHiveFiles(cwd);
      return { cwd, kind: 'worktree', branch, ...(env ? { env } : {}) };
    });
  }

  isAgentWorktree(cwd: string): boolean {
    const rel = relative(this.root, resolve(cwd));
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
    let parts = rel.split(sep);
    if (parts[0] === 'users') {
      if (parts.length < 3 || !SAFE_ID.test(parts[1]!)) return false;
      parts = parts.slice(2);
    }
    if (parts.length === 2) return parts[0] === 'runs' && SAFE_ID.test(parts[1]!);
    return parts.length === 1 && SAFE_ID.test(parts[0]!) && !['agents', 'users', 'runs'].includes(parts[0]!);
  }

  baseRepoPath(project: Pick<Project, 'id' | 'settings'>, repo?: Pick<ProjectRepo, 'id' | 'sourceKind' | 'source'> | null): string | null {
    if (repo) {
      const src = projectRepoSource(repo);
      if (src?.kind === 'path') return src.path;
      if (!SAFE_ID.test(repo.id)) return null;
      const own = join(this.reposRoot, repo.id);
      const legacy = SAFE_ID.test(project.id) ? join(this.reposRoot, project.id) : null;
      return !existsSync(join(own, '.git')) && legacy && existsSync(join(legacy, '.git')) ? legacy : own;
    }
    const src = repoSource(project);
    if (src?.kind === 'path') return src.path;
    return SAFE_ID.test(project.id) ? join(this.reposRoot, project.id) : null;
  }

  async removeProjectFiles(input: { projectId: Id; repoIds: Id[]; checkouts: string[]; pathRepos: string[] }): Promise<void> {
    for (const dir of new Set(input.checkouts)) {
      const rel = relative(this.root, resolve(dir));
      if (!CHECKOUT_PATH.test(rel.split(sep).join('/'))) continue;
      await rm(join(this.root, rel), { recursive: true, force: true });
    }
    for (const id of new Set([...input.repoIds, input.projectId])) {
      if (SAFE_ID.test(id)) await rm(join(this.reposRoot, id), { recursive: true, force: true });
    }
    for (const repo of new Set(input.pathRepos)) {
      if (isAbsolute(repo) && existsSync(repo)) await this.#git(['worktree', 'prune'], repo).catch(() => '');
    }
  }

  async removeAgentWorktree(input: { cwd: string; project: Pick<Project, 'id' | 'settings'>; repo?: Pick<ProjectRepo, 'id' | 'sourceKind' | 'source'> | null; branch: string | null }): Promise<void> {
    if (!this.isAgentWorktree(input.cwd)) throw new Error('Not an agent worktree');
    const repo = this.baseRepoPath(input.project, input.repo);
    const cwd = resolve(input.cwd);
    const work = async () => {
      if (!existsSync(cwd)) return;
      const dotGit = await stat(join(cwd, '.git')).catch(() => null);
      if (dotGit?.isFile()) {
        const common = resolve(cwd, await this.#git(['rev-parse', '--git-common-dir'], cwd));
        await this.#git(['worktree', 'remove', '--force', cwd], common);
        await this.#git(['worktree', 'prune'], common).catch(() => '');
        return;
      }
      if (!dotGit?.isDirectory()) throw new Error('The worktree directory is not a git repository');
      if (input.branch) {
        if (!repo || !existsSync(repo)) throw new Error('Cannot keep the branch: the base repository is missing');
        await this.#git(['fetch', '--no-tags', cwd, `refs/heads/${input.branch}:refs/heads/${input.branch}`], repo).catch((err: unknown) => {
          throw new Error(`Cannot keep branch ${input.branch} in the base repository: ${err instanceof Error ? err.message.split('\n')[0] : String(err)}`);
        });
      }
      await rm(cwd, { recursive: true, force: true });
    };
    return repo ? this.#locks.run(repo, work) : work();
  }

  async neutralizeClaudeSettings(cwd: string): Promise<string[]> {
    const changed: string[] = [];
    for (const rel of ['.claude/settings.local.json', 'CLAUDE.local.md']) {
      if (existsSync(join(cwd, rel)) && !(await this.#tracked(cwd, rel))) {
        await rm(join(cwd, rel), { force: true });
        changed.push(rel);
      }
    }
    for (const rel of ['.claude/settings.json', '.claude/settings.local.json']) {
      const file = join(cwd, rel);
      if (!existsSync(file)) continue;
      const raw = await readFile(file, 'utf8').catch(() => '');
      const safe = safeClaudeSettings(raw);
      if (safe === null) continue;
      await writeFile(file, safe);
      if (await this.#tracked(cwd, rel)) await this.#git(['update-index', '--skip-worktree', '--', rel], cwd).catch(() => '');
      changed.push(rel);
    }
    return changed;
  }

  async #tracked(cwd: string, rel: string): Promise<boolean> {
    if (!existsSync(join(cwd, '.git'))) return false;
    return this.#git(['ls-files', '--error-unmatch', '--', rel], cwd).then(
      () => true,
      () => false,
    );
  }

  async #baseRef(repo: string, defaultBranch: string | undefined): Promise<string> {
    const candidates = defaultBranch ? [`origin/${defaultBranch}`, defaultBranch] : [];
    candidates.push('origin/HEAD', 'HEAD');
    for (const ref of candidates) {
      const ok = await this.#git(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`], repo).then(
        () => true,
        () => false,
      );
      if (ok) return ref;
    }
    throw new Error('The repository has no commits');
  }

  async #excludeHiveFiles(repo: string): Promise<void> {
    const common = await this.#git(['rev-parse', '--git-common-dir'], repo).catch(() => '.git');
    const file = join(resolve(repo, common), 'info', 'exclude');
    const current = await readFile(file, 'utf8').catch(() => '');
    const missing = ['/.claude/skills/', '/.hive/'].filter((line) => !current.split('\n').includes(line));
    if (!missing.length) return;
    await mkdir(join(resolve(repo, common), 'info'), { recursive: true });
    await appendFile(file, `${current && !current.endsWith('\n') ? '\n' : ''}# Hive5: skills materialised for agents, run attachments\n${missing.join('\n')}\n`);
  }
}

const SAFE_SETTINGS_KEYS = new Set(['$schema', 'includeCoAuthoredBy', 'cleanupPeriodDays', 'outputStyle', 'spinnerTipsEnabled', 'alwaysThinkingEnabled']);

export function safeClaudeSettings(raw: string): string | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return raw.trim() ? '{}\n' : null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return '{}\n';
  const entries = Object.entries(parsed as Record<string, unknown>);
  const kept = entries.filter(([k]) => SAFE_SETTINGS_KEYS.has(k));
  if (kept.length === entries.length) return null;
  return `${JSON.stringify(Object.fromEntries(kept), null, 2)}\n`;
}
