import { describe, expect, it } from 'vitest';
import { chunkCode, symbolOf } from './chunker.ts';
import { codeIndexConfig } from './config.ts';
import { classifyPath, isBinary, languageOf, looksMinified } from './files.ts';
import { parseLsTree, repoSourceOf, sourceKey } from './git.ts';

const ts = (path = 'src/a.ts') => ({ path, family: 'c' as const });

function fn(name: string, body = 3): string {
  return [`/** ${name} docs */`, `export function ${name}(x: number): number {`, ...Array.from({ length: body }, (_, i) => `  const v${i} = x + ${i};`), '  return x;', '}'].join('\n');
}

describe('chunkCode', () => {
  it('keeps a small file in one chunk with its line range and first symbol', () => {
    const src = `import { a } from './a';\n\n${fn('alpha')}\n`;
    const chunks = chunkCode(src, ts());
    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toMatchObject({ index: 0, startLine: 1, endLine: 9, symbol: 'alpha' });
    expect(chunks[0]!.embedText.startsWith('src/a.ts · alpha\n')).toBe(true);
  });

  it('cuts at top-level declarations and keeps doc comments with them', () => {
    const src = [fn('alpha', 20), '', fn('beta', 20), '', fn('gamma', 20)].join('\n');
    const chunks = chunkCode(src, ts(), { maxLines: 30 });
    expect(chunks.map((c) => c.symbol)).toEqual(['alpha', 'beta', 'gamma']);
    for (const c of chunks) expect(c.content.startsWith('/**')).toBe(true);
    // line ranges are contiguous code, 1-based, inclusive
    expect(chunks[1]!.startLine).toBe(chunks[0]!.endLine + 2);
    const lines = src.split('\n');
    for (const c of chunks) expect(lines.slice(c.startLine - 1, c.endLine).join('\n')).toBe(c.content);
  });

  it('packs small neighbours together', () => {
    const src = Array.from({ length: 6 }, (_, i) => fn(`f${i}`, 1)).join('\n\n');
    const chunks = chunkCode(src, ts(), { maxLines: 30 });
    expect(chunks.length).toBeLessThan(6);
    expect(chunks[0]!.symbol).toBe('f0');
  });

  it('splits a large class at its members and remembers the class line as context', () => {
    const methods = Array.from({ length: 6 }, (_, i) => [`  method${i}(a: string) {`, ...Array.from({ length: 12 }, (_, j) => `    console.log(a, ${j});`), '  }'].join('\n'));
    const src = ['export class Big {', ...methods, '}'].join('\n');
    const chunks = chunkCode(src, ts(), { maxLines: 30 });
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks[0]!.content.startsWith('export class Big {')).toBe(true);
    expect(chunks[1]!.embedText).toContain('export class Big {');
    expect(chunks.some((c) => c.symbol === 'method3')).toBe(true);
    for (const c of chunks) expect(c.endLine - c.startLine + 1).toBeLessThanOrEqual(30);
  });

  it('python: def / class boundaries with decorators', () => {
    const body = Array.from({ length: 15 }, (_, i) => `    x${i} = ${i}`).join('\n');
    const src = `import os\n\n@cached\ndef load(path):\n${body}\n    return x0\n\n\nclass Repo:\n    def __init__(self):\n${body}\n`;
    const chunks = chunkCode(src, { path: 'a.py', family: 'python' }, { maxLines: 25 });
    expect(chunks.map((c) => c.symbol)).toEqual(['load', 'Repo']);
    expect(chunks[0]!.content).toContain('import os');
    expect(chunks[0]!.content).toContain('@cached');
  });

  it('markdown: cut at headings', () => {
    const para = Array.from({ length: 12 }, (_, i) => `Line ${i} of text.`).join('\n');
    const src = `# Title\n\n${para}\n\n## Install\n\n${para}\n\n## Usage\n\n${para}\n`;
    const chunks = chunkCode(src, { path: 'README.md', family: 'markdown' }, { maxLines: 20 });
    expect(chunks.map((c) => c.symbol)).toEqual(['Title', 'Install', 'Usage']);
  });

  it('falls back to blank-line / hard splits and caps the number of chunks', () => {
    const src = Array.from({ length: 500 }, (_, i) => `  value_${i},`).join('\n');
    const chunks = chunkCode(src, { path: 'x.json', family: 'data' }, { maxLines: 50, maxChunks: 4 });
    expect(chunks).toHaveLength(4);
    expect(chunks[0]!.startLine).toBe(1);
    expect(chunks[1]!.startLine).toBe(51);
  });

  it('a minified-style single long line becomes bounded chunks', () => {
    expect(chunkCode('', ts())).toEqual([]);
    const chunks = chunkCode('x'.repeat(5000), ts(), { maxChars: 1000 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.embedText.length).toBeLessThanOrEqual(1400);
  });
});

describe('symbolOf', () => {
  it.each([
    ['func (s *Server) Handle(w http.ResponseWriter) {', 'Handle'],
    ['pub fn spawn_agent(cfg: &Config) -> Result<()> {', 'spawn_agent'],
    ['impl Runner for CoreRunner {', 'CoreRunner'],
    ['export const createIndex = (ctx) => {', 'createIndex'],
    ['export type Mode = "a" | "b";', 'Mode'],
    ['CREATE TABLE knowledge_code_files (', 'knowledge_code_files'],
    ['  async searchDetailed(input: X): Promise<Y> {', 'searchDetailed'],
    ['if (x) {', null],
  ])('%s → %s', (line, expected) => {
    expect(symbolOf(line, 'c')).toBe(expected);
  });
});

describe('file selection', () => {
  const max = 256 * 1024;
  it('detects languages', () => {
    expect(languageOf('apps/server/src/a.ts')?.id).toBe('ts');
    expect(languageOf('crates/x/src/lib.rs')?.id).toBe('rust');
    expect(languageOf('Dockerfile')?.id).toBe('docker');
    expect(languageOf('docs/PLAN.md')?.family).toBe('markdown');
    expect(languageOf('logo.png')).toBeNull();
    expect(languageOf('.gitignore')).toBeNull();
  });
  it('skips dependencies, lock files, bundles, big and unknown files', () => {
    expect(classifyPath('node_modules/x/index.js', 10, max)).toEqual({ skip: 'vendored' });
    expect(classifyPath('web/dist/app.js', 10, max)).toEqual({ skip: 'vendored' });
    expect(classifyPath('package-lock.json', 10, max)).toEqual({ skip: 'vendored' });
    expect(classifyPath('a/b.min.js', 10, max)).toEqual({ skip: 'vendored' });
    expect(classifyPath('a/b.ts', max + 1, max)).toEqual({ skip: 'size' });
    expect(classifyPath('img/a.png', 10, max)).toEqual({ skip: 'unsupported' });
    expect(classifyPath('src/a.ts', 10, max)).toMatchObject({ language: { id: 'ts' } });
  });
  it('recognizes binary and minified content', () => {
    expect(isBinary(Buffer.from([0x41, 0x00, 0x42]))).toBe(true);
    expect(isBinary(Buffer.from([0xff, 0xfe, 0xfd]))).toBe(true);
    expect(isBinary(Buffer.from('zażółć gęślą jaźń', 'utf8'))).toBe(false);
    expect(looksMinified('a'.repeat(5000))).toBe(true);
    expect(looksMinified('const a = 1;\nconst b = 2;\n')).toBe(false);
  });
});

describe('repository source', () => {
  it('reads the source of a project repository (PLQ-454), with the keys of the per-project index', () => {
    expect(repoSourceOf({ sourceKind: 'path', source: '/srv/repo' })).toEqual({ kind: 'path', path: '/srv/repo' });
    expect(repoSourceOf({ sourceKind: 'path', source: 'relative' })).toBeNull();
    expect(repoSourceOf({ sourceKind: 'path', source: '/srv/../etc' })).toBeNull();
    expect(repoSourceOf({ sourceKind: 'url', source: 'file:///tmp/r' })).toEqual({ kind: 'url', url: 'file:///tmp/r' });
    expect(repoSourceOf({ sourceKind: 'url', source: 'ftp://x/y' })).toBeNull();
    expect(repoSourceOf({ sourceKind: 'github', source: 'acme/shop' })).toEqual({ kind: 'url', url: 'https://github.com/acme/shop.git', github: 'acme/shop' });
    expect(repoSourceOf({ sourceKind: 'github', source: 'not a repo' })).toBeNull();
    expect(sourceKey({ kind: 'url', url: 'https://github.com/acme/shop.git', github: 'acme/shop' }, 'main')).toBe('github:acme/shop@main');
    expect(sourceKey(repoSourceOf({ sourceKind: 'url', source: 'file:///tmp/r' })!, null)).toBe('url:file:///tmp/r');
  });
  it('parses ls-tree -r -l -z output', () => {
    const out = ['100644 blob aaa      12\tsrc/a.ts', '120000 blob bbb      5\tlink', '160000 commit ccc       -\tsub', '100755 blob ddd    100\tbin/run.sh', ''].join('\0');
    expect(parseLsTree(out)).toEqual([
      { path: 'src/a.ts', sha: 'aaa', size: 12 },
      { path: 'bin/run.sh', sha: 'ddd', size: 100 },
    ]);
  });
});

describe('config', () => {
  it('reads limits from the environment', () => {
    const c = codeIndexConfig({ HIVE_CODE_INDEX_MAX_FILE_KB: '64', HIVE_CODE_INDEX_INTERVAL_MIN: '0', HIVE_CODE_INDEX_MAX_FILES: 'abc' });
    expect(c).toMatchObject({ enabled: true, maxFileBytes: 64 * 1024, intervalMs: 0, maxFiles: 5000 });
    expect(codeIndexConfig({ HIVE_CODE_INDEX: 'off' })).toMatchObject({ enabled: false });
  });
});
