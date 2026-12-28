import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';

export interface SandboxPolicy {
  allowedRoots: string[];
  deniedPaths: string[];
}

export interface GuardResult {
  ok: boolean;
  reason?: string;
}

const SECRET_BASENAMES = [/^\.env(\..+)?$/i, /^\.credentials\.json$/i, /^\.netrc$/i, /^\.git-credentials$/i, /^id_(rsa|ed25519|ecdsa)$/];
const SECRET_BASENAME_ALLOW = new Set(['.env.example', '.env.sample', '.env.template']);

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

  checkPath(raw: string): GuardResult {
    if (!raw) return { ok: true };
    const expanded = raw.startsWith('~') ? join('/nonexistent-home', raw.slice(1)) : raw;
    const abs = realish(resolve(this.#cwd, expanded));
    const root = this.#roots.find((r) => within(abs, r));
    if (!root) return { ok: false, reason: `The path ${raw} is outside the agent's working directory.` };
    const denied = this.#denied.find((d) => within(abs, d) && !within(root, d));
    if (denied) return { ok: false, reason: `Access to ${raw} is blocked.` };
    if (isSecretName(abs)) return { ok: false, reason: `The file ${basename(abs)} may contain secrets: access blocked.` };
    return { ok: true };
  }

  checkCommand(command: string): GuardResult {
    const text = command.replace(/\\\n/g, ' ');
    if (/\/proc\b|\/sys\/|\benviron\b|\/run\/secrets|\/var\/run\/secrets/.test(text)) {
      return { ok: false, reason: 'The command refers to the process environment or secrets: blocked.' };
    }
    if (/(^|[\s'"=;|&(<>])(\.env(\.[\w-]+)?|\.credentials\.json|\.git-credentials|\.netrc)(?=$|[\s'"/;|&)<>])/.test(text) && !/\.env\.(example|sample|template)\b/.test(text)) {
      return { ok: false, reason: 'The command refers to a file with secrets: blocked.' };
    }
    for (const d of this.#denied) {
      if (this.#roots.some((r) => within(r, d))) {
        for (const m of text.matchAll(new RegExp(`${escapeRe(d)}(?:${escapeRe(sep)}[^\\s'"\`;|&)]*)?`, 'g'))) {
          const ref = m[0];
          if (!this.#roots.some((r) => within(resolve(ref), r))) return { ok: false, reason: `The command refers to ${ref}: blocked.` };
        }
      } else if (text.includes(d)) {
        return { ok: false, reason: `The command refers to ${d}: blocked.` };
      }
    }
    return { ok: true };
  }

  checkTool(toolName: string, input: unknown): GuardResult {
    const rec = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
    if (toolName === 'Bash') return this.checkCommand(typeof rec['command'] === 'string' ? rec['command'] : '');
    const keys = FILE_TOOL_KEYS[toolName];
    if (!keys) return { ok: true };
    for (const key of keys) {
      const v = rec[key];
      if (typeof v !== 'string' || !v) continue;
      if (key === 'pattern' || key === 'glob') {
        if (!isAbsolute(v) && !v.startsWith('~') && !v.includes('..')) continue;
        const prefix = v.split(/[*?[{]/)[0] ?? '';
        const res = this.checkPath(prefix || '.');
        if (!res.ok) return res;
        if (v.includes('..') && !this.checkPath(v.replace(/[*?[{].*$/, '')).ok) return { ok: false, reason: `The pattern ${v} goes outside the working directory.` };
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
