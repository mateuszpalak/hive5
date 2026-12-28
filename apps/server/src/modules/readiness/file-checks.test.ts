import { describe, expect, it } from 'vitest';
import { checkFiles } from './file-checks.ts';
import { READ_LIMITS, type RepoFiles } from './repo-files.ts';

interface Fixture extends RepoFiles {
  reads: string[];
}

function repo(contents: Record<string, string>, over: { truncated?: boolean; sizes?: Record<string, number> } = {}): Fixture {
  const reads: string[] = [];
  return {
    reads,
    truncated: over.truncated ?? false,
    entries: Object.entries(contents).map(([path, text]) => ({ path, sha: path, size: over.sizes?.[path] ?? text.length })),
    read: async (sha) => {
      reads.push(sha);
      return contents[sha] ?? null;
    },
  };
}
const pkg = (scripts: Record<string, string>) => JSON.stringify({ scripts });

describe('readiness checks of repository files (PLQ-919, D187)', () => {
  it('finds instructions, commands and CI and names where', async () => {
    const found = await checkFiles(
      repo({
        'AGENTS.md': '# Rules',
        'package.json': pkg({ test: 'vitest run', 'check:lint': 'eslint .', typecheck: 'tsc' }),
        '.github/workflows/ai-policy.yml': 'on: push',
        '.github/workflows/ci.yml': 'on: push',
      }),
    );
    expect(found).toEqual({
      instructions: { state: 'ok', reason: 'found', evidence: 'AGENTS.md' },
      tests: { state: 'ok', reason: 'found', evidence: 'package.json: test' },
      lint: { state: 'ok', reason: 'found', evidence: 'package.json: check:lint' },
      types: { state: 'ok', reason: 'found', evidence: 'package.json: typecheck' },
      ci: { state: 'ok', reason: 'found', evidence: '.github/workflows/ci.yml' },
    });
  });

  it('a JavaScript repository without any of it has five problems, and the npm placeholder is not a test', async () => {
    const found = await checkFiles(repo({ 'package.json': pkg({ test: 'echo "Error: no test specified" && exit 1' }), 'CLAUDE.md': '' }));
    expect(found.instructions).toEqual({ state: 'problem', reason: 'empty_file', evidence: 'CLAUDE.md' });
    for (const check of ['tests', 'lint', 'types', 'ci'] as const) expect(found[check], check).toEqual({ state: 'problem', reason: 'not_found' });
  });

  it('test files without a command are a problem that says so', async () => {
    const found = await checkFiles(repo({ 'package.json': pkg({}), 'src/a.test.ts': '' }));
    expect(found.tests).toEqual({ state: 'problem', reason: 'no_command', evidence: 'src/a.test.ts' });
  });

  it('knows what the toolchain of a language brings, and does not guess the rest', async () => {
    const rust = await checkFiles(repo({ 'Cargo.toml': '[package]', 'src/lib.rs': '' }));
    expect(rust.lint).toEqual({ state: 'ok', reason: 'built_in' });
    expect(rust.types).toEqual({ state: 'ok', reason: 'built_in' });
    expect(rust.tests, 'unit tests of Rust live inside source files').toEqual({ state: 'unknown', reason: 'cannot_tell' });
    expect((await checkFiles(repo({ 'Cargo.toml': '', 'tests/data.gitignore': '' }))).tests, 'data next to tests is not a test').toEqual({ state: 'unknown', reason: 'cannot_tell' });
    const python = await checkFiles(repo({ 'pyproject.toml': '[tool.ruff]\nline-length = 100', 'tests/test_app.py': 'x' }));
    expect(python.lint).toMatchObject({ state: 'ok', evidence: 'pyproject.toml' });
    expect(python.tests).toMatchObject({ state: 'ok', evidence: 'tests/test_app.py' });
    expect(python.types).toEqual({ state: 'problem', reason: 'not_found' });
    expect((await checkFiles(repo({ 'pom.xml': '' }))).lint).toEqual({ state: 'unknown', reason: 'cannot_tell' });
    expect((await checkFiles(repo({ 'README.md': 'x' }))).tests).toEqual({ state: 'unknown', reason: 'unknown_project' });
  });

  it('never calls something missing when it did not see everything', async () => {
    const cut = await checkFiles(repo({ 'package.json': pkg({}) }, { truncated: true }));
    for (const check of ['instructions', 'tests', 'lint', 'types', 'ci'] as const) expect(cut[check], check).toEqual({ state: 'unknown', reason: 'incomplete' });
    for (const text of ['{ not json', '[]']) expect((await checkFiles(repo({ 'package.json': text }))).lint).toEqual({ state: 'unknown', reason: 'incomplete' });
  });

  it('bounds how much it reads, and copied code does not count', async () => {
    const big = repo({ 'package.json': pkg({ lint: 'x' }) }, { sizes: { 'package.json': READ_LIMITS.fileBytes + 1 } });
    expect((await checkFiles(big)).lint).toEqual({ state: 'unknown', reason: 'incomplete' });
    expect(big.reads).toEqual([]);
    const many = repo(Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`p${i}/package.json`, pkg({})])));
    expect((await checkFiles(many)).tests).toEqual({ state: 'unknown', reason: 'incomplete' });
    expect(many.reads).toHaveLength(READ_LIMITS.files);
    expect((await checkFiles(repo({ 'package.json': pkg({}), 'node_modules/x/package.json': pkg({ lint: 'x' }) }))).lint).toEqual({ state: 'problem', reason: 'not_found' });
  });

  it('shows names only: neither the body of a script nor control characters of a name', async () => {
    const secret = 'TOKEN=s3cr3t';
    const found = await checkFiles(repo({ 'package.json': pkg({ test: `${secret} vitest`, 'lint:\u202eevil': 'x' }), Makefile: `types: ${secret}\n\techo` }));
    expect(JSON.stringify(found)).not.toContain('s3cr3t');
    expect(found.lint).toMatchObject({ evidence: 'package.json: lint:evil' });
    expect(found.types).toMatchObject({ evidence: 'Makefile: types' });
  });
});
