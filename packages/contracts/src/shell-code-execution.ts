import { analyzeShellCommand, shellProgramName, type ShellCommand } from './shell-analysis.ts';
import { SHELLS } from './shell-wrappers.ts';

interface UnsafeOptions {
  readonly long?: readonly string[];
  readonly short?: string;
  readonly word?: readonly string[];
}

const STARTS_PROGRAM_OR_WRITES_FILE: ReadonlyMap<string, UnsafeOptions> = new Map<string, UnsafeOptions>([
  ['git', { long: ['--ext-diff', '--output', '--upload-pack', '--receive-pack', '--exec', '--extcmd', '--config-env', '--exec-path', '--open-files-in-pager'] }],
  ['rg', { long: ['--pre', '--hostname-bin'] }],
  ['fd', { long: ['--exec', '--exec-batch'], short: 'xX' }],
  ['fdfind', { long: ['--exec', '--exec-batch'], short: 'xX' }],
  ['sort', { long: ['--compress-program', '--output'], short: 'o' }],
  ['tar', { long: ['--to-command', '--checkpoint-action', '--use-compress-program', '--rsh-command', '--info-script', '--new-volume-script'], short: 'IF' }],
  ['zip', { long: ['--unzip-command', '--test'], short: 'T' }],
  ['split', { long: ['--filter'] }],
  ['find', { word: ['-exec', '-execdir', '-ok', '-okdir', '-delete', '-fprint', '-fprint0', '-fprintf', '-fls'] }],
  ['go', { word: ['-exec', '-toolexec', '-vettool', '-overlay', '-modfile', '--exec', '--toolexec', '--vettool', '--overlay', '--modfile'] }],
  ['cargo', { long: ['--config'] }],
  ['npm', { long: ['--script-shell', '--node-options'] }],
  ['pnpm', { long: ['--script-shell', '--node-options'] }],
]);

const LEAVES_THE_PROJECT: ReadonlyMap<string, UnsafeOptions> = new Map<string, UnsafeOptions>([
  ['npm', { long: ['--prefix'], short: 'C' }],
  ['pnpm', { long: ['--dir'], short: 'C' }],
  ['yarn', { long: ['--cwd'] }],
  ['cargo', { long: ['--manifest-path'] }],
  ['go', { short: 'C' }],
  ['make', { long: ['--file', '--makefile', '--directory', '--eval', '--include-dir'], short: 'fCI' }],
  ['just', { long: ['--justfile', '--working-directory', '--shell'], short: 'fd' }],
]);

const SHORTEST_ABBREVIATION = '--ex'.length;

function usesOption(args: readonly string[], unsafe: UnsafeOptions | undefined): boolean {
  if (!unsafe) return false;
  for (const arg of args) {
    if (arg === '--') return false;
    const name = arg.split('=', 1)[0]!;
    if (unsafe.word?.includes(name)) return true;
    if (name.startsWith('--')) {
      if (name.length >= SHORTEST_ABBREVIATION && unsafe.long?.some((option) => option.startsWith(name))) return true;
    } else if (unsafe.short && /^-[A-Za-z0-9]/.test(name) && [...unsafe.short].some((letter) => name.includes(letter))) return true;
  }
  return false;
}

function gitOpensPager(args: readonly string[]): boolean {
  return args.includes('grep') && usesOption(args, { short: 'O' });
}

function tarWithoutDash(args: readonly string[]): boolean {
  const first = args[0] ?? '';
  return /^[A-Za-z]+$/.test(first) && /[IF]/.test(first);
}

export function optionStartsProgramOrWritesFile(argv: readonly string[]): boolean {
  const program = shellProgramName(argv[0] ?? '');
  const args = argv.slice(1);
  if (usesOption(args, STARTS_PROGRAM_OR_WRITES_FILE.get(program))) return true;
  if (program === 'git') return gitOpensPager(args);
  return program === 'tar' && tarWithoutDash(args);
}

export function optionLeavesTheProject(argv: readonly string[]): boolean {
  const program = shellProgramName(argv[0] ?? '');
  const args = argv.slice(1);
  if (program === 'make' && args.some((a) => /^[^-=][^=]*=/.test(a))) return true;
  return usesOption(args, LEAVES_THE_PROJECT.get(program));
}

const INTERPRETER =
  /^(python[\d.]*|pypy[\d.]*|node|nodejs|deno|bun|tsx|ts-node|perl[\d.]*|ruby[\d.]*|php[\d.]*|lua[\d.]*|luajit|osascript|pwsh|powershell|rscript|julia|tclsh|wish|expect|groovy|scala|guile)$/i;
const EDITOR_OR_DEBUGGER = new Set(['vi', 'vim', 'nvim', 'view', 'ex', 'ed', 'emacs', 'nano', 'less', 'more', 'man', 'gdb', 'lldb']);

export function isInterpreter(program: string): boolean {
  const base = shellProgramName(program);
  return SHELLS.has(base) || INTERPRETER.test(base);
}

export function opensShell(program: string): boolean {
  return EDITOR_OR_DEBUGGER.has(shellProgramName(program));
}

const ONLY_ASKS_ABOUT_ITSELF = /^(-v|-V|-h|--version|--help)$/;
const PYTHON_CHECKS = new Set(['pytest', 'unittest', 'mypy', 'ruff', 'black', 'isort', 'flake8', 'pylint', 'pyright', 'compileall', 'py_compile', 'json.tool']);
const PROJECT_TASKS: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['bun', new Set(['test', 'install', 'pm'])],
  ['deno', new Set(['test', 'lint', 'fmt', 'check', 'task'])],
  ['node', new Set(['--test', '--check'])],
]);

function interpreterRunsLooseCode(argv: readonly string[]): boolean {
  const base = shellProgramName(argv[0]!);
  const [first = '', second = ''] = argv.slice(1);
  if (argv.length === 2 && ONLY_ASKS_ABOUT_ITSELF.test(first)) return false;
  if (/^python/.test(base) && first === '-m') return !PYTHON_CHECKS.has(second);
  return !PROJECT_TASKS.get(base)?.has(first);
}

const PROJECT_TOOL_PATH = /^(\.\/)?((node_modules\/\.bin|\.?venv\/bin|vendor\/bin)\/[^/]+|gradlew|mvnw)$/;

const FETCH_AND_RUN = /(?:^|[\s;&|(])(?:npx|pnpx|bunx|(?:npm|pnpm|yarn|bun)\s+(?:exec|x|dlx))(?=$|\s)(?:\s+(?:--no-install|--no|--))*\s*([^\s;&|)]*)/g;
const PROJECT_TOOLS = new Set([
  'tsc',
  'vue-tsc',
  'svelte-check',
  'vitest',
  'jest',
  'mocha',
  'eslint',
  'prettier',
  'biome',
  'oxlint',
  'stylelint',
  'knip',
  'turbo',
  'nx',
  'vite',
  'rollup',
  'webpack',
  'tsup',
  'playwright',
  'cypress',
]);

function fetchesUnknownTool(command: string): boolean {
  return [...command.matchAll(FETCH_AND_RUN)].some((m) => !PROJECT_TOOLS.has(m[1]!));
}

const GIT_RUNS_COMMANDS = new Set(['submodule', 'bisect', 'difftool', 'mergetool', 'filter-branch', 'hook']);
const GIT_CONFIG_READS = /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l|get|list)$/;

export function gitSubcommandRunsCommands(sub: string): boolean {
  return GIT_RUNS_COMMANDS.has(sub);
}

function gitRunsLooseCode(args: readonly string[]): boolean {
  const at = args.findIndex((a, i) => !a.startsWith('-') && args[i - 1] !== '-C');
  const before = at < 0 ? args : args.slice(0, at);
  if (before.some((a) => /^-c/.test(a))) return true;
  const sub = args[at] ?? '';
  if (sub === 'config') return !args.slice(at + 1).some((a) => GIT_CONFIG_READS.test(a));
  return gitSubcommandRunsCommands(sub);
}

const SED_RUNS_OR_WRITES = /s([^\w\s\\])(?:\\.|(?!\1)[^\\])*\1(?:\\.|(?!\1)[^\\])*\1[gpiIm\d]*[ew]|(?:^|[;{}\d$/!])\s*[ew](?:\s|$)/;
const AWK_RUNS_OR_WRITES = /system\s*\(|\|&|[^|]\|\s*(?:getline|")|getline\s*<|>\s*["(]/;

function textToolRunsLooseCode(base: string, args: readonly string[]): boolean {
  if (/^g?sed$/.test(base)) return usesOption(args, { long: ['--file'], short: 'f' }) || args.some((a) => SED_RUNS_OR_WRITES.test(a));
  if (/^[gmn]?awk$/.test(base)) return args.some((a) => /^(-[fiEl]|--(file|include|exec|load))/.test(a)) || args.some((a) => AWK_RUNS_OR_WRITES.test(a));
  return false;
}

const REDIRECTS_PROGRAMS =
  /^(PATH|SHELL|BASH_ENV|ENV|PROMPT_COMMAND|VISUAL|(.*_)?(PAGER|EDITOR)|LD_.*|DYLD_.*|GIT_.*|NODE_OPTIONS|NODE_PATH|PYTHON.*|PERL.*|RUBY(OPT|LIB)|RUSTC.*|CARGO_.*|npm_config_.*|JAVA_TOOL_OPTIONS|LESS(OPEN|CLOSE))$/i;

function commandRunsLooseCode(cmd: ShellCommand): boolean {
  const program = cmd.argv[0] ?? '';
  const base = shellProgramName(program);
  const args = cmd.argv.slice(1);
  if (Object.keys(cmd.env).some((name) => REDIRECTS_PROGRAMS.test(name))) return true;
  if (isInterpreter(program)) return interpreterRunsLooseCode(cmd.argv);
  if (opensShell(program) || optionStartsProgramOrWritesFile(cmd.argv)) return true;
  if (program.includes('/') && !PROJECT_TOOL_PATH.test(program)) return true;
  return base === 'git' ? gitRunsLooseCode(args) : textToolRunsLooseCode(base, args);
}

export function runsLooseCode(command: string): boolean {
  if (fetchesUnknownTool(command)) return true;
  const analysis = analyzeShellCommand(command);
  return analysis.opaque || analysis.commands.some(commandRunsLooseCode);
}

export function expandsVariables(command: string): boolean {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const c = command[i]!;
    if (quote === "'") {
      if (c === "'") quote = null;
    } else if (c === '\\') i += 1;
    else if (c === '"') quote = quote ? null : '"';
    else if (c === "'" && !quote) quote = "'";
    else if (c === '$') {
      const next = command[i + 1] ?? '';
      if (/[A-Za-z0-9_{[(@*]/.test(next) || (!quote && /['"]/.test(next))) return true;
    }
  }
  return false;
}
