const SHARED_PARENT = /^\/((var\/)?home|users|private|volumes|mnt|media|usr|system|library)\/[^/]+$/i;
const MIN_ROOT_SEGMENTS = 2;

export function usableWorkingDirectory(cwd: string | null | undefined): string | null {
  if (!cwd || !cwd.startsWith('/') || /[\0\\\r\n]/.test(cwd)) return null;
  const root = cwd.replace(/\/$/, '');
  const segments = root.slice(1).split('/');
  if (segments.length < MIN_ROOT_SEGMENTS || segments.some((s) => !s || s === '.' || s === '..')) return null;
  return SHARED_PARENT.test(root) ? null : root;
}

interface WorkingDirectoryEnv {
  cwd: string | null;
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : '';
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function normalizeSegments(path: string): string[] | null {
  const out: string[] = [];
  for (const seg of path.split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (!out.length) return null;
      out.pop();
      continue;
    }
    out.push(seg);
  }
  return out;
}

export function workspaceRelativePath(filePath: string, env: WorkingDirectoryEnv): string | null {
  if (!filePath || filePath.includes('\0') || filePath.includes('\\') || /[\r\n]/.test(filePath)) return null;
  if (filePath.startsWith('~')) return null;
  const cwd = usableWorkingDirectory(env.cwd);
  if (!cwd) return null;
  if (filePath.startsWith('/')) {
    const root = normalizeSegments(cwd);
    const full = normalizeSegments(filePath);
    if (!root || !full || full.length <= root.length) return null;
    for (let i = 0; i < root.length; i += 1) if (root[i] !== full[i]) return null;
    return full.slice(root.length).join('/');
  }
  const rel = normalizeSegments(filePath);
  return rel && rel.length ? rel.join('/') : null;
}

export function insideWorkingDirectory(target: string, cwd: string | null): boolean {
  return target.startsWith('/') && !target.split('/').includes('..') && workspaceRelativePath(target, { cwd }) !== null;
}

const PATH_KEYS = ['file_path', 'filePath', 'notebook_path', 'notebookPath'] as const;

function patchPaths(input: Record<string, unknown>): string[] | null {
  const files = input['files'] ?? [];
  const changes = input['changes'] ?? [];
  if (!Array.isArray(files) || !Array.isArray(changes) || files.length > changes.length) return null;
  const onlyNewFiles = changes.every((c) => record(c)['kind'] === 'add');
  return onlyNewFiles ? [...files.map(str), ...changes.map((c) => str(record(c)['path']))] : null;
}

export function touchedPaths(call: { input: unknown }): string[] | null {
  const input = record(call.input);
  const patch = patchPaths(input);
  return patch && [...new Set([...PATH_KEYS.filter((k) => input[k] !== undefined && input[k] !== '').map((k) => str(input[k])), ...patch])];
}

export function touchedRelativePaths(call: { input: unknown }, env: WorkingDirectoryEnv): string[] | null {
  const paths = touchedPaths(call);
  if (!paths?.length) return null;
  const inside = paths.map((p) => workspaceRelativePath(p, env)).filter((p) => p !== null);
  return inside.length === paths.length ? [...new Set(inside)] : null;
}
