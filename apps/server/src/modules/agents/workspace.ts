import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { appendFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { Id, Project } from '@hive/contracts';

const execFileAsync = promisify(execFile);

/**
 * Agent workspaces under <HIVE_DATA_DIR>/workspaces:
 * - scratch:  workspaces/agents/<agentId>   — default for non-coding runs
 * - worktree: workspaces/<taskId>           — git worktree of the project repo on branch hive/task-<n>
 * Isolated (hive5-core, per-user uid) runs get private copies instead:
 * - scratch:  workspaces/agents/<agentId>/users/<userId>
 * - clone:    workspaces/users/<userId>/<taskId> — standalone clone (objects copied, no link to the
 *   shared base repo, which the session's uid cannot access) with `origin` = the upstream URL
 *
 * The project repo comes from `project.settings.repoPath` (existing local clone) or is cloned once
 * from `settings.repoUrl` / `https://github.com/<settings.githubRepo>.git` (or the repo mapped to the
 * project in Integracje → GitHub) into <HIVE_DATA_DIR>/repos/<projectId>.
 *
 * Private GitHub repos: the org's GitHub token is passed to git only through the environment
 * (GIT_CONFIG_* → an `http.extraheader` for clone/fetch; HIVE_GIT_TOKEN for the credential helper
 * that `git push` in the worktree uses). It is never written to a URL or to .git/config.
 */

export interface WorkspaceInfo {
  cwd: string;
  kind: 'worktree' | 'scratch' | 'custom';
  branch: string | null;
  /** why a worktree could not be created (fell back to scratch) */
  note?: string;
  /** extra environment for the agent process (HIVE_GIT_TOKEN for pushing to GitHub) */
  env?: Record<string, string>;
}

export type GitRunner = (args: string[], cwd: string, env?: Record<string, string>) => Promise<string>;

export const defaultGit: GitRunner = async (args, cwd, env = {}) => {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo', ...env },
    timeout: 5 * 60_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  return stdout.trim();
};

/** GitHub access for a project: the mapped repo (owner/name) and the org's token. */
export interface GitHubAccess {
  repo?: string | null;
  token?: string | null;
}

const GITHUB_REPO_RE = /^[\w.-]+\/[\w.-]+$/;

/** Per-command git config (env only — nothing persisted) authenticating https://github.com. */
export function githubAuthEnv(token: string | null | undefined): Record<string, string> {
  if (!token) return {};
  const basic = Buffer.from(`x-access-token:${token}`).toString('base64');
  return { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader', GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${basic}` };
}

/** Credential helper stored in the repo config: reads the token from the agent's environment. */
export const GITHUB_CREDENTIAL_HELPER = '!f() { test "$1" = get && test -n "$HIVE_GIT_TOKEN" && echo username=x-access-token && echo "password=$HIVE_GIT_TOKEN"; }; f';

const SAFE_ID = /^[A-Za-z0-9_-]{1,80}$/;

export function taskBranchName(task: { id: Id; number?: number | null }): string {
  return task.number ? `hive/task-${task.number}` : `hive/task-${task.id.slice(0, 8)}`;
}

export function repoSource(project: Pick<Project, 'settings'>, github: GitHubAccess = {}): { kind: 'path'; path: string } | { kind: 'url'; url: string } | null {
  const s = project.settings ?? {};
  if (typeof s['repoPath'] === 'string' && s['repoPath'] && isAbsolute(s['repoPath'])) return { kind: 'path', path: s['repoPath'] };
  if (typeof s['repoUrl'] === 'string' && /^(https:\/\/|git@|ssh:\/\/|file:\/\/)/.test(s['repoUrl'])) return { kind: 'url', url: s['repoUrl'] };
  if (typeof s.githubRepo === 'string' && GITHUB_REPO_RE.test(s.githubRepo)) return { kind: 'url', url: `https://github.com/${s.githubRepo}.git` };
  // Integracje → GitHub → "Repozytoria projektów"
  if (typeof github.repo === 'string' && GITHUB_REPO_RE.test(github.repo)) return { kind: 'url', url: `https://github.com/${github.repo}.git` };
  return null;
}

export class WorkspaceManager {
  readonly root: string;
  readonly reposRoot: string;
  readonly #git: GitRunner;
  readonly #locks = new Map<string, Promise<unknown>>();

  constructor(opts: { dataDir: string; git?: GitRunner }) {
    this.root = join(opts.dataDir, 'workspaces');
    this.reposRoot = join(opts.dataDir, 'repos');
    this.#git = opts.git ?? defaultGit;
  }

  /** Serialise git operations per repository (worktree add/fetch are not concurrency safe). */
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

  async scratch(agentId: Id, owner?: Id): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(agentId)) throw new Error('Niepoprawny identyfikator agenta');
    if (owner !== undefined && !SAFE_ID.test(owner)) throw new Error('Niepoprawny identyfikator użytkownika');
    const cwd = owner ? join(this.root, 'agents', agentId, 'users', owner) : join(this.root, 'agents', agentId);
    await mkdir(cwd, { recursive: true });
    return { cwd, kind: 'scratch', branch: null };
  }

  /** Base repository for a project (clone on first use, fetch afterwards). */
  async repoFor(project: Pick<Project, 'id' | 'settings'>, github: GitHubAccess = {}): Promise<string> {
    const src = repoSource(project, github);
    if (!src) throw new Error('Projekt nie ma skonfigurowanego repozytorium — ustaw repozytorium GitHub w Ustawienia → Projekty albo w Integracje → GitHub');
    const auth = src.kind === 'url' && src.url.startsWith('https://github.com/') ? githubAuthEnv(github.token) : {};
    if (src.kind === 'path') {
      if (!existsSync(src.path)) throw new Error(`Repozytorium ${src.path} nie istnieje`);
      return src.path;
    }
    if (!SAFE_ID.test(project.id)) throw new Error('Niepoprawny identyfikator projektu');
    const dir = join(this.reposRoot, project.id);
    return this.#locked(dir, async () => {
      if (existsSync(join(dir, '.git'))) {
        await this.#git(['fetch', '--prune', 'origin'], dir, auth).catch(() => '');
      } else {
        await mkdir(this.reposRoot, { recursive: true });
        await this.#git(['clone', '--no-tags', src.url, dir], this.reposRoot, auth);
      }
      if (github.token && src.url.startsWith('https://github.com/')) {
        // lets `git push` / `gh`-less PR flows in worktrees authenticate with $HIVE_GIT_TOKEN
        await this.#git(['config', '--local', 'credential.https://github.com.helper', GITHUB_CREDENTIAL_HELPER], dir).catch(() => '');
      }
      return dir;
    });
  }

  /**
   * git worktree for a task (reused when it already exists). With `owner` (isolated runs): a
   * standalone clone private to that user instead.
   */
  async forTask(input: { task: { id: Id; number?: number | null }; project: Pick<Project, 'id' | 'settings'>; github?: GitHubAccess; owner?: Id }): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.task.id)) throw new Error('Niepoprawny identyfikator zadania');
    if (input.owner !== undefined) return this.#cloneForTask({ ...input, owner: input.owner });
    const cwd = join(this.root, input.task.id);
    const branch = taskBranchName(input.task);
    const github = input.github ?? {};
    const repo = await this.repoFor(input.project, github);
    const env = github.token ? { HIVE_GIT_TOKEN: github.token } : undefined;
    return this.#locked(repo, async () => {
      if (existsSync(join(cwd, '.git'))) {
        const current = (await this.#git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd).catch(() => branch)) || branch;
        return { cwd, kind: 'worktree', branch: current, ...(env ? { env } : {}) };
      }
      await mkdir(this.root, { recursive: true });
      const base = await this.#baseRef(repo, input.project.settings?.defaultBranch);
      const branchExists = await this.#git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], repo).then(
        () => true,
        () => false,
      );
      await this.#git(branchExists ? ['worktree', 'add', cwd, branch] : ['worktree', 'add', '-b', branch, cwd, base], repo);
      await this.#excludeHiveFiles(repo);
      return { cwd, kind: 'worktree', branch, ...(env ? { env } : {}) };
    });
  }

  async #cloneForTask(input: { task: { id: Id; number?: number | null }; project: Pick<Project, 'id' | 'settings'>; github?: GitHubAccess; owner: Id }): Promise<WorkspaceInfo> {
    if (!SAFE_ID.test(input.owner)) throw new Error('Niepoprawny identyfikator użytkownika');
    const cwd = join(this.root, 'users', input.owner, input.task.id);
    const branch = taskBranchName(input.task);
    const github = input.github ?? {};
    const src = repoSource(input.project, github);
    const repo = await this.repoFor(input.project, github);
    const env = github.token ? { HIVE_GIT_TOKEN: github.token } : undefined;
    return this.#locked(repo, async () => {
      if (existsSync(join(cwd, '.git'))) {
        const current = (await this.#git(['rev-parse', '--abbrev-ref', 'HEAD'], cwd).catch(() => branch)) || branch;
        return { cwd, kind: 'worktree', branch: current, ...(env ? { env } : {}) };
      }
      await mkdir(join(this.root, 'users', input.owner), { recursive: true });
      const base = await this.#baseRef(repo, input.project.settings?.defaultBranch);
      // --no-local copies the objects: the clone never points back at the shared base repo
      await this.#git(['clone', '--no-local', '--no-tags', '--no-checkout', repo, cwd], this.root);
      const upstream = src?.kind === 'url' ? src.url : null;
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

  /**
   * Claude Code settings shipped by the repository must not run on the server: hooks execute
   * shell commands, permission rules could allow tools without approval, `env`/`apiKeyHelper` could
   * change the account. Local settings files are removed; the committed `.claude/settings.json` is
   * reduced to harmless keys and hidden from git (`skip-worktree`) so the agent never commits the
   * change. Returns the neutralized files.
   */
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
    throw new Error('Repozytorium nie ma żadnego commita');
  }

  /** Keep materialised skills out of `git status` (info/exclude is shared by all worktrees). */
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

/** Keys of Claude Code settings that cannot run code, grant tools or change the account. */
const SAFE_SETTINGS_KEYS = new Set(['$schema', 'includeCoAuthoredBy', 'cleanupPeriodDays', 'outputStyle', 'spinnerTipsEnabled', 'alwaysThinkingEnabled']);

/**
 * Reduce a settings.json to harmless keys. Returns the new content, or null when the file has
 * nothing dangerous (no change needed).
 */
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
