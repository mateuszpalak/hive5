import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

/**
 * Filesystem guard for agent tool calls.
 *
 * Every agent run shares the server's OS user, so the operating system does not stop an agent from
 * reading other users' Claude logins, server secrets or `/proc/<pid>/environ`. Until runs are
 * isolated by uid/container, every file-touching tool call is checked here (PreToolUse hook +
 * canUseTool), independent of the permission mode and of any allow rules a repository's
 * `.claude/settings.json` might add:
 *
 * - file tools (Read/Write/Edit/Glob/Grep/LS/Notebook*) may only touch paths inside the allowed
 *   roots (the run's workspace), never a denied path or a secret file name;
 * - Bash commands are scanned for references to denied locations (best effort — real isolation is
 *   the sandbox/uid separation described in docs/ARCHITECTURE.md).
 */

export interface SandboxPolicy {
  /** directories the agent may read and write (the run's cwd first) */
  allowedRoots: string[];
  /** absolute paths that are never accessible (unless they contain an allowed root — then only the root is reachable) */
  deniedPaths: string[];
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
}

/** File names that hold secrets wherever they are. */
const SECRET_BASENAMES = [/^\.env(\..+)?$/i, /^\.credentials\.json$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^id_(rsa|ed25519|ecdsa)$/];
const SECRET_BASENAME_ALLOW = new Set(['.env.example', '.env.sample', '.env.template']);

/** Locations that are always denied (process environments, mounted secrets). */
export const ALWAYS_DENIED = ['/proc', '/sys', '/run/secrets', '/var/run/secrets', '/root', '/etc/shadow'];

const FILE_TOOL_KEYS: Record<string, string[]> = {
  Read: ['file_path'],
  Write: ['file_path'],
  Edit: ['file_path'],
  MultiEdit: ['file_path'],
  NotebookRead: ['notebook_path'],
  NotebookEdit: ['notebook_path'],
  Glob: ['path', 'pattern'],
  Grep: ['path', 'glob'],
  LS: ['path'],
};

function within(child: string, parent: string): boolean {
  if (child === parent) return true;
  const rel = relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}

/** Resolve symlinks of the longest existing prefix so `ln -s /etc x; Read x/passwd` is caught. */
export function realish(p: string): string {
  let current = normalize(p);
  const tail: string[] = [];
  for (let i = 0; i < 64; i++) {
    try {
      const real = realpathSync(current);
      return tail.length ? join(real, ...tail.reverse()) : real;
    } catch {
      const parent = dirname(current);
      if (parent === current) break;
      tail.push(basename(current));
      current = parent;
    }
  }
  return normalize(p);
}

function isSecretName(p: string): boolean {
  const name = basename(p);
  if (SECRET_BASENAME_ALLOW.has(name.toLowerCase())) return false;
  return SECRET_BASENAMES.some((re) => re.test(name));
}

export class SandboxGuard {
  readonly #roots: string[];
  readonly #denied: string[];
  readonly #cwd: string;

  constructor(policy: SandboxPolicy) {
    if (!policy.allowedRoots.length) throw new Error('SandboxGuard: at least one allowed root is required');
    this.#roots = policy.allowedRoots.map((r) => realish(resolve(r)));
    this.#cwd = this.#roots[0]!;
    this.#denied = [...new Set([...ALWAYS_DENIED, ...policy.deniedPaths].map((d) => realish(resolve(d))))];
  }

  get roots(): readonly string[] {
    return this.#roots;
  }

  /** Check one path argument (relative paths resolve against the run's cwd). */
  checkPath(raw: string): GuardResult {
    if (!raw) return { ok: true };
    const expanded = raw.startsWith('~') ? join('/nonexistent-home', raw.slice(1)) : raw;
    const abs = realish(resolve(this.#cwd, expanded));
    const root = this.#roots.find((r) => within(abs, r));
    if (!root) return { ok: false, reason: `Ścieżka ${raw} jest poza katalogiem roboczym agenta.` };
    // a denied path that contains the root itself (e.g. the repo root in dev) does not block the root
    const denied = this.#denied.find((d) => within(abs, d) && !within(root, d));
    if (denied) return { ok: false, reason: `Dostęp do ${raw} jest zablokowany.` };
    if (isSecretName(abs)) return { ok: false, reason: `Plik ${basename(abs)} może zawierać sekrety — dostęp zablokowany.` };
    return { ok: true };
  }

  /** Best-effort scan of a shell command for references to denied locations. */
  checkCommand(command: string): GuardResult {
    const text = command.replace(/\\\n/g, ' ');
    if (/\/proc\b|\/sys\/|\benviron\b|\/run\/secrets|\/var\/run\/secrets/.test(text)) {
      return { ok: false, reason: 'Polecenie odwołuje się do środowiska procesów lub sekretów — zablokowane.' };
    }
    if (/(^|[\s'"=;|&(<>])(\.env(\.[\w-]+)?|\.credentials\.json|\.git-credentials|\.netrc)(?=$|[\s'"/;|&)<>])/.test(text) && !/\.env\.(example|sample|template)\b/.test(text)) {
      return { ok: false, reason: 'Polecenie odwołuje się do pliku z sekretami — zablokowane.' };
    }
    for (const d of this.#denied) {
      if (this.#roots.some((r) => within(r, d))) {
        // ancestors of the workspace: block references to the ancestor that escape the workspace
        for (const m of text.matchAll(new RegExp(`${escapeRe(d)}(?:${escapeRe(sep)}[^\\s'"\`;|&)]*)?`, 'g'))) {
          const ref = m[0];
          if (!this.#roots.some((r) => within(resolve(ref), r))) return { ok: false, reason: `Polecenie odwołuje się do ${ref} — zablokowane.` };
        }
      } else if (text.includes(d)) {
        return { ok: false, reason: `Polecenie odwołuje się do ${d} — zablokowane.` };
      }
    }
    return { ok: true };
  }

  /** Check a tool call; non-file tools pass. */
  checkTool(toolName: string, input: unknown): GuardResult {
    const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    if (toolName === 'Bash') return this.checkCommand(typeof rec['command'] === 'string' ? rec['command'] : '');
    const keys = FILE_TOOL_KEYS[toolName];
    if (!keys) return { ok: true };
    for (const key of keys) {
      const v = rec[key];
      if (typeof v !== 'string' || !v) continue;
      // glob patterns: only check the static prefix / absolute patterns
      if (key === 'pattern' || key === 'glob') {
        if (!isAbsolute(v) && !v.startsWith('~') && !v.includes('..')) continue;
        const prefix = v.split(/[*?[{]/)[0] ?? '';
        const res = this.checkPath(prefix || '.');
        if (!res.ok) return res;
        if (v.includes('..') && !this.checkPath(v.replace(/[*?[{].*$/, '')).ok) return { ok: false, reason: `Wzorzec ${v} wychodzi poza katalog roboczy.` };
        continue;
      }
      const res = this.checkPath(v);
      if (!res.ok) return res;
    }
    return { ok: true };
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
}
