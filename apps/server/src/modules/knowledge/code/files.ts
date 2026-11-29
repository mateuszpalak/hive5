/**
 * Which files of a repository are indexed, and as what language. Only files committed to the
 * indexed branch are seen (so whatever .gitignore excludes is never there); on top of that
 * dependencies, build output, lock files, minified bundles and anything that is not text code or
 * docs are left out.
 */

/** Language family drives the chunker's boundary rules. */
export type LanguageFamily = 'c' | 'python' | 'ruby' | 'markup' | 'markdown' | 'data' | 'shell' | 'sql' | 'plain';

export interface LanguageInfo {
  /** short id shown in the UI (ts, py, go, …) */
  id: string;
  family: LanguageFamily;
}

const EXT: Record<string, LanguageInfo> = {};
const add = (family: LanguageFamily, ids: Record<string, string[]>) => {
  for (const [id, exts] of Object.entries(ids)) for (const e of exts) EXT[e] = { id, family };
};
add('c', {
  ts: ['ts', 'mts', 'cts'],
  tsx: ['tsx'],
  js: ['js', 'mjs', 'cjs'],
  jsx: ['jsx'],
  go: ['go'],
  rust: ['rs'],
  java: ['java'],
  kotlin: ['kt', 'kts'],
  swift: ['swift'],
  c: ['c', 'h'],
  cpp: ['cc', 'cpp', 'cxx', 'hpp', 'hh', 'hxx'],
  csharp: ['cs'],
  php: ['php'],
  scala: ['scala'],
  dart: ['dart'],
  css: ['css', 'scss', 'less'],
  vue: ['vue'],
  svelte: ['svelte'],
  proto: ['proto'],
  graphql: ['graphql', 'gql'],
  zig: ['zig'],
});
add('python', { python: ['py', 'pyi'] });
add('ruby', { ruby: ['rb', 'rake', 'gemspec'], elixir: ['ex', 'exs'], lua: ['lua'] });
add('shell', { shell: ['sh', 'bash', 'zsh', 'fish'], powershell: ['ps1'] });
add('sql', { sql: ['sql'] });
add('markup', { html: ['html', 'htm'], xml: ['xml'] });
add('markdown', { markdown: ['md', 'mdx', 'markdown'], rst: ['rst'], text: ['txt'] });
add('data', { yaml: ['yml', 'yaml'], toml: ['toml'], json: ['json', 'jsonc'], ini: ['ini', 'cfg', 'conf'], env: ['env.example'] });

const NAMES: Record<string, LanguageInfo> = {
  Dockerfile: { id: 'docker', family: 'shell' },
  Makefile: { id: 'make', family: 'shell' },
  Rakefile: { id: 'ruby', family: 'ruby' },
  Gemfile: { id: 'ruby', family: 'ruby' },
  Justfile: { id: 'make', family: 'shell' },
  Procfile: { id: 'shell', family: 'shell' },
  '.env.example': { id: 'env', family: 'data' },
};

/** Directories never indexed (dependencies, build output, caches, VCS metadata). */
const SKIP_DIRS = new Set([
  'node_modules',
  'vendor',
  'bower_components',
  'dist',
  'build',
  'out',
  'target',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.git',
  '.hg',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.gradle',
  '.idea',
  '.vscode',
  'Pods',
  'DerivedData',
  '.terraform',
  'third_party',
]);

/** Generated or vendored files by name. */
const SKIP_FILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lockb',
  'Cargo.lock',
  'Gemfile.lock',
  'poetry.lock',
  'composer.lock',
  'go.sum',
  'Pipfile.lock',
  'mix.lock',
  'flake.lock',
  'npm-shrinkwrap.json',
]);

const SKIP_SUFFIX = ['.min.js', '.min.css', '.map', '.bundle.js', '.snap', '.pb.go', '_pb2.py', '.generated.ts', '.d.ts.map'];

export type SkipReason = 'vendored' | 'unsupported' | 'size' | 'binary' | 'limit';

export function languageOf(path: string): LanguageInfo | null {
  const name = path.slice(path.lastIndexOf('/') + 1);
  if (NAMES[name]) return NAMES[name]!;
  if (name.endsWith('.env.example')) return EXT['env.example']!;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  return EXT[name.slice(dot + 1).toLowerCase()] ?? null;
}

/** null = index it; otherwise why not (before reading the content). */
export function classifyPath(path: string, size: number, maxFileBytes: number): { language: LanguageInfo } | { skip: SkipReason } {
  const parts = path.split('/');
  const name = parts[parts.length - 1]!;
  if (parts.slice(0, -1).some((d) => SKIP_DIRS.has(d))) return { skip: 'vendored' };
  if (SKIP_FILES.has(name) || SKIP_SUFFIX.some((s) => name.endsWith(s))) return { skip: 'vendored' };
  const language = languageOf(path);
  if (!language) return { skip: 'unsupported' };
  if (size > maxFileBytes) return { skip: 'size' };
  if (size === 0) return { skip: 'unsupported' };
  return { language };
}

/** Text check on the content: NUL bytes or invalid UTF-8 → binary. */
export function isBinary(buf: Buffer): boolean {
  const head = buf.subarray(0, Math.min(buf.length, 8000));
  if (head.includes(0)) return true;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return false;
  } catch {
    return true;
  }
}

/** Heuristic for generated files that slipped through by name: very long lines. */
export function looksMinified(text: string): boolean {
  const lines = text.split('\n');
  if (lines.length === 0) return false;
  const long = lines.filter((l) => l.length > 1000).length;
  return long > 0 && (long / lines.length > 0.1 || text.length / lines.length > 500);
}
