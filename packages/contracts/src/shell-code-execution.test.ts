import { describe, expect, it } from 'vitest';
import { autoLevelAllows } from './autonomy.ts';
import { matchesPermissionRule, proposePermissionRules } from './permission-rules.ts';

const env = { cwd: '/work/run-1' };
const bash = (command: string) => ({ kind: 'tool' as const, tool: 'Bash', input: { command } });
const auto = (command: string) => autoLevelAllows(bash(command), env);
const prefixOf = (command: string) => {
  const r = proposePermissionRules(bash(command), env);
  return r.ok ? (r.proposals.find((p) => p.kind === 'bash_prefix')?.pattern ?? null) : null;
};
const covered = (pattern: string, command: string) => matchesPermissionRule({ kind: 'bash_prefix', pattern }, bash(command), env);

describe('Auto keeps ordinary project work free of questions', () => {
  it.each([
    'npm test',
    'npm ci',
    'npm run typecheck && npm run lint',
    'npm test -- src/a.test.ts',
    'npx vitest run src/a.test.ts',
    'npx --no-install tsc --noEmit',
    'node_modules/.bin/eslint src',
    './gradlew test',
    'make test',
    'cargo test -j 4',
    'go test ./...',
    'pytest -q tests',
    'python3 -m pytest -q',
    'python3 --version',
    'node --test',
    'bun test',
    'git status --short',
    'git diff HEAD~1 -- src',
    'git log --oneline -5',
    'git grep -n "useState" -- src',
    'git switch -c feature',
    'git add -A && git commit -m "fix: a thing"',
    'git config --get user.name',
    'rg -n "TODO" src',
    'grep -rn "foo$" src | head -20',
    'grep -c node package.json',
    "sed -n '1,20p' src/a.ts",
    "sed -i 's/foo/bar/g' src/a.ts",
    "awk '{print $1}' data.txt",
    'sort -u names.txt | uniq -c',
    'tar -tzf out.tgz',
    'find src -name "*.ts"',
    'cd src && ls',
    'mkdir -p src/x && cp a.txt src/x/',
    'NODE_ENV=test npm test',
    'npm test; echo $?',
  ])('%s', (command) => expect(auto(command)).toBe(true));
});

describe('Auto asks before running loose code (D158)', () => {
  it.each([
    'python3 build.py',
    'python3.12 build.py',
    'python -m http.server',
    'node build.js',
    'npx tsx build.ts',
    'ts-node build.ts',
    'bash build.sh',
    'sh ./build.sh',
    './build.sh',
    'tools/build',
    'timeout 5 node build.js',
    'env python3 build.py',
    'npm test && node build.js',
    'cat build.sh | sh',
    'npx some-package',
    'npx -y vitest-look-alike',
    'pnpm dlx some-package',
    'bun x some-package',
    'npx',
  ])('%s', (command) => expect(auto(command)).toBe(false));

  it.each([
    'git grep -O./x foo',
    'git grep --open-files=./x foo',
    'git -c core.pager=./x log',
    'git config core.pager ./x',
    'git submodule foreach ls',
    'git log --output=notes.txt',
    'GIT_PAGER=./x git log',
    'PATH=.:bin npm test',
    'export NODE_OPTIONS=x; npm test',
    'rg --pre ./x foo',
    'sort --compress-prog=./x a',
    'tar xf a.tar --to-command=./x',
    'tar -I ./x -xf a.tar',
    'tar xIf ./x a.tar',
    'split --filter=./x a',
    'go test -exec ./x ./...',
    'cargo --config a.toml test',
    'find . -okdir ls',
    'fd -x ls',
    "sed 's/a/ls/e' a.txt",
    "sed '1e ls' a.txt",
    "sed -n 'w b.txt' a.txt",
    'awk \'BEGIN{system("ls")}\'',
    'awk -f x.awk a.txt',
    'vim -c ":!ls" a.txt',
  ])('%s', (command) => expect(auto(command)).toBe(false));
});

describe('Auto asks when it cannot tell which file a command touches (D158)', () => {
  it.each([
    'cat $HOME/.ssh/config',
    'cat "$HOME/x"',
    'cat ${HOME}/x',
    "cat $'x'",
    'cat {/etc/hosts,a}',
    'cat \\/etc/hosts',
    'cat .\\./x',
    'cat "."./x',
    'cat .?/x',
    'grep -f/etc/hosts a',
    'cd && cat x',
    'cd - && ls',
    'cd; ls',
    'cp x .git/hooks/pre-commit',
    'r\\m a.txt',
    "'rm' a.txt",
  ])('%s', (command) => expect(auto(command)).toBe(false));

  it('reads files of the working directory only', () => {
    const read = (tool: string, input: Record<string, string>) => autoLevelAllows({ kind: 'tool', tool, input }, env);
    expect(read('Read', { file_path: '/work/run-1/src/a.ts' })).toBe(true);
    expect(read('Grep', { pattern: 'x', path: '/work/run-1' })).toBe(true);
    expect(read('Glob', { pattern: '**/*.ts' })).toBe(true);
    expect(read('Read', { file_path: '/home/me/.ssh/id_ed25519' })).toBe(false);
    expect(read('Grep', { pattern: 'x', path: '../other' })).toBe(false);
    expect(read('Glob', { pattern: '/etc/*' })).toBe(false);
  });
});

describe('prefix rules and options that start another program (D158)', () => {
  it.each(['tar xf a.tar', 'cp a b', 'tee a', 'vim a', 'python3.12 a.py', 'tsx a.ts', 'npx tsx a.ts', 'uv run python a.py', 'git submodule update', 'git grep -Oless x', 'make test CC=./x'])(
    'proposes no prefix for %s',
    (command) => expect(prefixOf(command)).toBeNull(),
  );

  it('still proposes prefixes for searches, history and project tasks', () => {
    expect(['git log -5', 'git grep x', 'rg x', 'sort a', 'npm run lint', 'npx vitest run', 'make test'].map(prefixOf)).toEqual([
      'git log',
      'git grep',
      'rg',
      'sort',
      'npm run lint',
      'npx vitest',
      'make test',
    ]);
  });

  it('an existing rule asks again for such options and for programs that no longer get a prefix', () => {
    expect(covered('git log', 'git log --stat -5')).toBe(true);
    expect(covered('git log', 'git log --output=/tmp/x')).toBe(false);
    expect(covered('git grep', 'git grep -n x')).toBe(true);
    expect(covered('git grep', 'git grep -nO./x x')).toBe(false);
    expect(covered('rg', 'rg --pretty x')).toBe(true);
    expect(covered('rg', 'rg --pre=./x x')).toBe(false);
    expect(covered('sort', 'sort -o /tmp/x a')).toBe(false);
    expect(covered('make test', 'make test -f other.mk')).toBe(false);
    expect(covered('npm test', 'npm test --prefix ../other')).toBe(false);
    expect(covered('npm test', 'npm test -- --config x')).toBe(true);
    for (const program of ['tar', 'cp', 'tee']) expect(covered(program, `${program} a b`), program).toBe(false);
  });
});
