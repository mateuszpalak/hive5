/**
 * PLQ-434: a tolerant reading of a shell command for the stop rules. Unlike `parseShellWords`
 * (permission-rules.ts), which refuses anything but a simple command, this reads *everything* a
 * shell would run: lists and pipelines (`;`, `&&`, `||`, `|`, `&`, newlines), subshells and
 * groups, command / process substitution, here-documents, `bash -c "…"`, `eval`, `ssh host "…"`,
 * wrappers (`sudo`, `env`, `nohup`, `timeout`, `xargs`, `find -exec`, `bundle exec`, `npx`, …),
 * variable assignments made earlier in the same call, brace expansion, ANSI-C quoting and
 * `git -c alias.x=…` / `git config alias.x …` aliases.
 *
 * The result is a flat list of every command found (nested ones included). It is used to decide
 * "stop and ask a person", so when in doubt it errs on the side of finding more: unknown variables
 * stay as literal `$NAME` text, a program name that cannot be known is flagged `dynamic`, and input
 * that is too large or nested too deep is reported as `opaque`.
 */

export interface ShellCommand {
  /** words after unwrapping wrappers (`sudo`, `env`, `nohup`, …); quotes resolved */
  readonly argv: readonly string[];
  /** variables in effect: assignments before the command, `env X=…`, and assignments / exports made earlier in the call */
  readonly env: Readonly<Record<string, string>>;
  /** the program name came from an expansion that cannot be resolved (`$X`, `$(…)`) */
  readonly dynamic: boolean;
  /** the commands before this one in its pipeline (`curl … | tee x | sh` → curl, tee for `sh`) */
  readonly pipeFrom: readonly ShellCommand[];
  /** here-document / here-string body fed to the command */
  readonly stdin: string | null;
  /** commands run inside its words' substitutions (`$(…)`, backticks, `<(…)`), at any depth */
  readonly subs: readonly ShellCommand[];
}

export interface ShellAnalysis {
  readonly commands: readonly ShellCommand[];
  /** too long, too deeply nested or too many commands to read completely */
  readonly opaque: boolean;
}

export const MAX_ANALYZED_COMMAND = 100_000;
const MAX_DEPTH = 8;
const MAX_COMMANDS = 400;
const MAX_UNWRAP = 16;

// ---- lexer ------------------------------------------------------------------------------------

type Piece = { k: 'lit'; text: string; quoted: boolean } | { k: 'var'; name: string; fallback: string | null; quoted: boolean } | { k: 'sub'; src: string; quoted: boolean };

interface Word {
  pieces: Piece[];
}

interface Heredoc {
  delim: string;
  strip: boolean;
  body: string;
}

type Op = ';' | '&&' | '||' | '|' | '&' | '(' | ')';

type Tok = { t: 'word'; word: Word } | { t: 'op'; op: Op } | { t: 'redir'; op: string; target: Word | null; heredoc: Heredoc | null };

const OP_START = new Set([';', '&', '|', '(', ')', '<', '>']);
const BLANK = new Set([' ', '\t', '\r', '\n']);

/** index of the `)` closing a `(` whose content starts at `from` (quotes and escapes skipped) */
function findClose(src: string, from: number): number {
  let depth = 1;
  let j = from;
  while (j < src.length) {
    const c = src[j]!;
    if (c === '\\') {
      j += 2;
      continue;
    }
    if (c === "'") {
      const e = src.indexOf("'", j + 1);
      j = e < 0 ? src.length : e + 1;
      continue;
    }
    if (c === '"') {
      j += 1;
      while (j < src.length && src[j] !== '"') j += src[j] === '\\' ? 2 : 1;
      j += 1;
      continue;
    }
    if (c === '(') depth += 1;
    if (c === ')') {
      depth -= 1;
      if (depth === 0) return j;
    }
    j += 1;
  }
  return src.length;
}

function findBacktick(src: string, from: number): number {
  let j = from;
  while (j < src.length) {
    if (src[j] === '\\') j += 2;
    else if (src[j] === '`') return j;
    else j += 1;
  }
  return src.length;
}

const ANSI_SIMPLE: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };

/** `$'…'` starting at the quote; returns the decoded text and the index after the closing quote */
function readAnsiC(src: string, quote: number): { text: string; end: number } {
  let out = '';
  let j = quote + 1;
  while (j < src.length && src[j] !== "'") {
    const c = src[j]!;
    if (c !== '\\') {
      out += c;
      j += 1;
      continue;
    }
    const n = src[j + 1] ?? '';
    if (n in ANSI_SIMPLE) {
      out += ANSI_SIMPLE[n];
      j += 2;
    } else if (n === 'x') {
      const m = /^[0-9a-fA-F]{1,2}/.exec(src.slice(j + 2));
      out += m ? String.fromCharCode(parseInt(m[0], 16)) : 'x';
      j += 2 + (m?.[0].length ?? 0);
    } else if (n === 'u' || n === 'U') {
      const m = (n === 'u' ? /^[0-9a-fA-F]{1,4}/ : /^[0-9a-fA-F]{1,8}/).exec(src.slice(j + 2));
      out += m ? String.fromCodePoint(Math.min(parseInt(m[0], 16), 0x10ffff)) : n;
      j += 2 + (m?.[0].length ?? 0);
    } else if (/[0-7]/.test(n)) {
      const m = /^[0-7]{1,3}/.exec(src.slice(j + 1))!;
      out += String.fromCharCode(parseInt(m[0], 8) & 0xff);
      j += 1 + m[0].length;
    } else {
      out += `\\${n}`;
      j += 2;
    }
  }
  return { text: out, end: Math.min(j + 1, src.length) };
}

class WordBuilder {
  readonly pieces: Piece[] = [];
  lit(text: string, quoted: boolean): void {
    const last = this.pieces.at(-1);
    if (last && last.k === 'lit' && last.quoted === quoted) last.text += text;
    else this.pieces.push({ k: 'lit', text, quoted });
  }
}

/** `$…` at `i` (the dollar sign); returns the index after it */
function readDollar(src: string, i: number, w: WordBuilder, quoted: boolean): number {
  const n = src[i + 1];
  if (n === '(') {
    if (src[i + 2] === '(') {
      const close = findClose(src, i + 2);
      w.pieces.push({ k: 'var', name: '((arith))', fallback: null, quoted });
      return Math.min(close + 1, src.length);
    }
    const close = findClose(src, i + 2);
    w.pieces.push({ k: 'sub', src: src.slice(i + 2, close), quoted });
    return Math.min(close + 1, src.length);
  }
  if (n === '{') {
    const close = src.indexOf('}', i + 2);
    const body = src.slice(i + 2, close < 0 ? src.length : close);
    const m = /^[#!]?([A-Za-z_][A-Za-z0-9_]*|\d+|[@*?#$!-])(?:(:?[-=+?])(.*))?$/s.exec(body);
    const name = m?.[1] ?? body;
    const fallback = m?.[2] && (m[2] === '-' || m[2] === ':-' || m[2] === '=' || m[2] === ':=') ? (m[3] ?? '') : null;
    w.pieces.push({ k: 'var', name, fallback, quoted });
    return close < 0 ? src.length : close + 1;
  }
  const m = /^([A-Za-z_][A-Za-z0-9_]*|\d|[@*?#$!-])/.exec(src.slice(i + 1));
  if (!m) {
    w.lit('$', quoted);
    return i + 1;
  }
  w.pieces.push({ k: 'var', name: m[1]!, fallback: null, quoted });
  return i + 1 + m[1]!.length;
}

function readWord(src: string, start: number): { word: Word; end: number } {
  const w = new WordBuilder();
  let i = start;
  while (i < src.length) {
    const c = src[i]!;
    if (BLANK.has(c)) break;
    if (OP_START.has(c)) {
      if ((c === '<' || c === '>') && src[i + 1] === '(') {
        const close = findClose(src, i + 2);
        w.pieces.push({ k: 'sub', src: src.slice(i + 2, close), quoted: false });
        i = Math.min(close + 1, src.length);
        continue;
      }
      break;
    }
    if (c === '\\') {
      if (src[i + 1] === '\n') i += 2;
      else if (i + 1 < src.length) {
        w.lit(src[i + 1]!, true);
        i += 2;
      } else i += 1;
      continue;
    }
    if (c === "'") {
      const close = src.indexOf("'", i + 1);
      const end = close < 0 ? src.length : close;
      w.lit(src.slice(i + 1, end), true);
      i = end + 1;
      continue;
    }
    if (c === '$' && src[i + 1] === "'") {
      const r = readAnsiC(src, i + 1);
      w.lit(r.text, true);
      i = r.end;
      continue;
    }
    if (c === '$' && src[i + 1] === '"') {
      i += 1;
      continue;
    }
    if (c === '"') {
      i += 1;
      w.lit('', true);
      while (i < src.length && src[i] !== '"') {
        const d = src[i]!;
        if (d === '\\') {
          const nx = src[i + 1] ?? '';
          if (nx === '\n') i += 2;
          else {
            w.lit(nx === '"' || nx === '\\' || nx === '$' || nx === '`' ? nx : `\\${nx}`, true);
            i += 2;
          }
          continue;
        }
        if (d === '$') {
          i = readDollar(src, i, w, true);
          continue;
        }
        if (d === '`') {
          const close = findBacktick(src, i + 1);
          w.pieces.push({ k: 'sub', src: src.slice(i + 1, close).replace(/\\([`$\\])/g, '$1'), quoted: true });
          i = close + 1;
          continue;
        }
        w.lit(d, true);
        i += 1;
      }
      i += 1;
      continue;
    }
    if (c === '`') {
      const close = findBacktick(src, i + 1);
      w.pieces.push({ k: 'sub', src: src.slice(i + 1, close).replace(/\\([`$\\])/g, '$1'), quoted: false });
      i = close + 1;
      continue;
    }
    if (c === '$') {
      i = readDollar(src, i, w, false);
      continue;
    }
    w.lit(c, false);
    i += 1;
  }
  return { word: { pieces: w.pieces }, end: Math.min(i, src.length) };
}

const REDIR_OPS = ['<<<', '<<-', '<<', '<>', '<&', '>>', '>&', '>|', '<', '>'];

function literalText(w: Word): string {
  return w.pieces.map((p) => (p.k === 'lit' ? p.text : p.k === 'var' ? `$${p.name}` : '')).join('');
}

function lex(src: string): Tok[] {
  const toks: Tok[] = [];
  let pending: Heredoc[] = [];
  let i = 0;
  const skipBlanks = () => {
    while (i < src.length && (src[i] === ' ' || src[i] === '\t')) i += 1;
  };
  while (i < src.length) {
    const c = src[i]!;
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1;
      continue;
    }
    if (c === '\\' && src[i + 1] === '\n') {
      i += 2;
      continue;
    }
    if (c === '\n') {
      toks.push({ t: 'op', op: ';' });
      i += 1;
      for (const hd of pending) {
        while (i < src.length) {
          const nl = src.indexOf('\n', i);
          const lineEnd = nl < 0 ? src.length : nl;
          const line = src.slice(i, lineEnd);
          i = lineEnd + 1;
          if ((hd.strip ? line.replace(/^\t+/, '') : line) === hd.delim) break;
          hd.body += `${line}\n`;
        }
      }
      pending = [];
      continue;
    }
    if (c === '#') {
      while (i < src.length && src[i] !== '\n') i += 1;
      continue;
    }
    const fd = /^\d+(?=[<>])/.exec(src.slice(i, i + 12));
    const atRedir = fd ? i + fd[0].length : i;
    const amp = src[atRedir] === '&' && src[atRedir + 1] === '>';
    if ((src[atRedir] === '<' || src[atRedir] === '>' || amp) && src[atRedir + 1] !== '(') {
      let j = atRedir;
      let op: string;
      if (amp) {
        op = src[j + 2] === '>' ? '&>>' : '&>';
        j += op.length;
      } else {
        op = REDIR_OPS.find((o) => src.startsWith(o, j))!;
        j += op.length;
      }
      i = j;
      skipBlanks();
      if (op === '<<' || op === '<<-') {
        const { word, end } = readWord(src, i);
        i = end;
        const hd: Heredoc = { delim: literalText(word), strip: op === '<<-', body: '' };
        pending.push(hd);
        toks.push({ t: 'redir', op, target: null, heredoc: hd });
        continue;
      }
      if (i >= src.length || BLANK.has(src[i]!) || (OP_START.has(src[i]!) && src[i + 1] !== '(')) {
        toks.push({ t: 'redir', op, target: null, heredoc: null });
        continue;
      }
      const { word, end } = readWord(src, i);
      i = end;
      toks.push({ t: 'redir', op, target: word, heredoc: null });
      continue;
    }
    if (src.startsWith('&&', i) || src.startsWith('||', i)) {
      toks.push({ t: 'op', op: src.slice(i, i + 2) as Op });
      i += 2;
      continue;
    }
    if (src.startsWith('|&', i)) {
      toks.push({ t: 'op', op: '|' });
      i += 2;
      continue;
    }
    if (c === ';' || c === '&' || c === '|' || c === '(' || c === ')') {
      toks.push({ t: 'op', op: c });
      i += src[i + 1] === ';' && c === ';' ? 2 : 1;
      continue;
    }
    const { word, end } = readWord(src, i);
    if (end <= i) {
      i += 1;
      continue;
    }
    i = end;
    toks.push({ t: 'word', word });
  }
  return toks;
}

// ---- evaluation -------------------------------------------------------------------------------

interface Scope {
  vars: Map<string, string>;
  gitAliases: Map<string, string>;
  depth: number;
  out: ShellCommand[];
  state: { opaque: boolean };
}

interface Field {
  value: string;
  dynamic: boolean;
}

interface RawCommand {
  words: Word[];
  redirs: Extract<Tok, { t: 'redir' }>[];
}

const ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;

function child(scope: Scope): Scope {
  return { vars: new Map(scope.vars), gitAliases: new Map(scope.gitAliases), depth: scope.depth + 1, out: scope.out, state: scope.state };
}

/** Run the analysis of nested source (a substitution, `bash -c`, `eval`, …); returns the commands it found. */
function nested(src: string, scope: Scope, pipeIn: readonly ShellCommand[] = []): ShellCommand[] {
  const before = scope.out.length;
  analyzeInto(src, child(scope), pipeIn);
  return scope.out.slice(before);
}

function braceExpand(text: string): string[] {
  const m = /^([^{}]*)\{([^{}]*,[^{}]*)\}([^{}]*)$/.exec(text);
  if (!m) return [text];
  return m[2]!.split(',').map((alt) => `${m[1]}${alt}${m[3]}`);
}

/** Expand a word into fields; substitutions are analysed into `subs`. */
function expandWord(word: Word, scope: Scope, subs: ShellCommand[], split: boolean): Field[] {
  const only = word.pieces.length === 1 ? word.pieces[0] : undefined;
  if (only && only.k === 'lit' && !only.quoted && split) return braceExpand(only.text).map((value) => ({ value, dynamic: false }));
  const fields: Field[] = [];
  let cur: Field | null = null;
  const add = (text: string, splittable: boolean, dynamic: boolean) => {
    if (!splittable || !split) {
      cur ??= { value: '', dynamic: false };
      cur.value += text;
      cur.dynamic ||= dynamic;
      return;
    }
    const parts = text.split(/[ \t\n]+/);
    parts.forEach((part, idx) => {
      if (idx > 0 && cur) {
        fields.push(cur);
        cur = null;
      }
      if (part || idx === 0) {
        cur ??= { value: '', dynamic: false };
        cur.value += part;
        cur.dynamic ||= dynamic;
      }
    });
  };
  for (const p of word.pieces) {
    if (p.k === 'lit') add(p.text, false, false);
    else if (p.k === 'var') {
      const known = scope.vars.get(p.name) ?? p.fallback;
      if (known !== null && known !== undefined) add(known, !p.quoted, false);
      else add(`$${p.name}`, false, true);
    } else {
      const inner = nested(p.src, scope);
      subs.push(...inner);
      // `$(echo git push -f)`: the printed text is known
      const printed = inner.length === 1 && !inner[0]!.dynamic ? printedText(inner[0]) : null;
      if (printed !== null) add(printed.replace(/\n+$/, ''), !p.quoted, false);
      else add('$(…)', false, true);
    }
  }
  if (cur) fields.push(cur);
  return fields;
}

function baseName(program: string): string {
  return (program.split('/').at(-1) ?? program).toLowerCase().replace(/\.exe$/, '');
}

/** index of the first non-option argument from `start` (`--` ends options) */
function skipOptions(argv: readonly string[], start: number, withValue: ReadonlySet<string> = new Set()): number {
  let i = start;
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === '--') return i + 1;
    if (!a.startsWith('-') || a === '-') return i;
    i += withValue.has(a) ? 2 : 1;
  }
  return i;
}

function quoteArg(a: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`;
}

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'mksh', 'ash', 'fish', 'csh', 'tcsh', 'busybox']);
const SUDO_VALUE = new Set([
  '-u',
  '-g',
  '-h',
  '-p',
  '-C',
  '-D',
  '-r',
  '-t',
  '-T',
  '-U',
  '--user',
  '--group',
  '--host',
  '--prompt',
  '--chdir',
  '--role',
  '--type',
  '--close-from',
  '--other-user',
  '--command-timeout',
]);
const ENV_VALUE = new Set(['-u', '--unset', '-C', '--chdir', '-P']);
const NICE_VALUE = new Set(['-n', '--adjustment']);
const IONICE_VALUE = new Set(['-c', '-n', '-p', '-P', '-u', '--class', '--classdata', '--pid']);
const STDBUF_VALUE = new Set(['-i', '-o', '-e', '--input', '--output', '--error']);
const TIMEOUT_VALUE = new Set(['-s', '-k', '--signal', '--kill-after']);
const CAFFEINATE_VALUE = new Set(['-t', '-w']);
const XARGS_VALUE = new Set(['-I', '-n', '-P', '-L', '-s', '-d', '-E', '-a', '--max-args', '--max-procs', '--delimiter', '--arg-file', '--max-lines', '--max-chars', '--eof', '--replace']);
const FLOCK_VALUE = new Set(['-w', '-E', '--timeout', '--wait', '--conflict-exit-code']);
const EXEC_VALUE = new Set(['-a']);
const SSH_VALUE = new Set(['-p', '-i', '-l', '-o', '-F', '-J', '-L', '-R', '-D', '-W', '-b', '-c', '-E', '-e', '-m', '-O', '-Q', '-S', '-w', '-B', '-I']);
const DOCKER_EXEC_VALUE = new Set(['-e', '--env', '-u', '--user', '-w', '--workdir', '--env-file', '--detach-keys']);
const NPX_VALUE = new Set(['-p', '--package', '--registry', '--cache', '--userconfig']);
const DOTENV_VALUE = new Set(['-e', '-c', '-v', '-p']);
const RUNUSER_VALUE = new Set(['-u', '-g', '-G', '--user', '--group', '--supp-group', '-s', '--shell']);
const RUNNER_SUBCOMMANDS: Record<string, readonly string[]> = {
  bundle: ['exec'],
  poetry: ['run'],
  pipenv: ['run'],
  pdm: ['run'],
  rye: ['run'],
  uv: ['run'],
  hatch: ['run'],
  npm: ['exec', 'x'],
  pnpm: ['exec', 'dlx'],
  yarn: ['exec', 'dlx'],
  bun: ['x'],
  mise: ['exec', 'x'],
  asdf: ['exec'],
  devbox: ['run'],
  nix: ['run', 'shell'],
};
const DECLARE_WORDS = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
const KEYWORDS_SKIP = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time', 'coproc']);
const KEYWORDS_END = new Set(['fi', 'done', 'esac', '}', 'in']);

function shellScriptOf(argv: readonly string[]): { inline: string | null; readsStdin: boolean } {
  let i = 1;
  let inline = false;
  if (baseName(argv[0]!) === 'busybox') i = 2;
  while (i < argv.length) {
    const a = argv[i]!;
    if (a === '--' || a === '-') {
      i += 1;
      break;
    }
    if (!/^[-+]/.test(a)) break;
    if (a === '-o' || a === '+o' || a === '-O' || a === '+O' || a === '--rcfile' || a === '--init-file') {
      i += 2;
      continue;
    }
    if (/^-[A-Za-z]+$/.test(a) && a.includes('c')) inline = true;
    if (a === '--command') inline = true;
    i += 1;
  }
  if (inline) return { inline: argv[i] ?? '', readsStdin: false };
  return { inline: null, readsStdin: i >= argv.length };
}

/** echo / printf feeding a shell through a pipe: the text it prints */
function printedText(cmd: ShellCommand | undefined): string | null {
  if (!cmd) return null;
  const p = baseName(cmd.argv[0] ?? '');
  if (p === 'echo') return cmd.argv.slice(skipOptions(cmd.argv, 1)).join(' ');
  if (p === 'printf') return cmd.argv.slice(1).join(' ').replace(/\\n/g, '\n');
  if (p === 'cat' && cmd.stdin !== null) return cmd.stdin;
  return null;
}

/**
 * Remove wrappers that run another command with the same arguments (`sudo`, `env`, `nohup`, …),
 * expand git aliases and analyse the code that interpreters (`bash -c`, `eval`, `ssh host …`,
 * `watch`, `find -exec`) will run. Returns the command that remains.
 */
function unwrap(argvIn: string[], dynIn: boolean, envIn: Record<string, string>, scope: Scope, extra: ShellCommand[]): { argv: string[]; dynamic: boolean; env: Record<string, string> } {
  let argv = argvIn;
  let dynamic = dynIn;
  const env = { ...envIn };
  const takeAssignments = (i: number): number => {
    let j = i;
    while (j < argv.length && ASSIGNMENT.test(argv[j]!)) {
      const a = argv[j]!;
      const eq = a.indexOf('=');
      env[a.slice(0, eq).replace(/\+$/, '')] = a.slice(eq + 1);
      j += 1;
    }
    return j;
  };
  const runNested = (src: string) => extra.push(...nested(src, scope));
  for (let round = 0; round < MAX_UNWRAP && argv.length; round += 1) {
    const prog = baseName(argv[0]!);
    const rest = (i: number) => {
      argv = argv.slice(i);
      dynamic = false;
    };
    switch (prog) {
      case 'sudo':
      case 'doas':
      case 'run0':
      case 'pkexec':
        rest(takeAssignments(skipOptions(argv, 1, SUDO_VALUE)));
        continue;
      case 'env': {
        let i = 1;
        let split: string | null = null;
        while (i < argv.length) {
          const a = argv[i]!;
          if (a === '--') {
            i += 1;
            break;
          }
          if (a === '-S' || a === '--split-string') {
            split = argv[i + 1] ?? '';
            i += 2;
            break;
          }
          if (a.startsWith('-S') || a.startsWith('--split-string=')) {
            split = a.startsWith('-S') ? a.slice(2) : a.slice('--split-string='.length);
            i += 1;
            break;
          }
          if (ASSIGNMENT.test(a)) {
            i = takeAssignments(i);
            continue;
          }
          if (!a.startsWith('-')) break;
          i += ENV_VALUE.has(a) ? 2 : 1;
        }
        i = takeAssignments(i);
        if (split !== null) {
          const words = lex(split).flatMap((t) => (t.t === 'word' ? [literalText(t.word)] : []));
          argv = [...words, ...argv.slice(i)];
          dynamic = false;
          continue;
        }
        rest(i);
        continue;
      }
      case 'nohup':
      case 'setsid':
      case 'chronic':
      case 'unbuffer':
      case 'builtin':
      case 'time':
      case 'nocorrect':
      case 'noglob':
        rest(skipOptions(argv, 1));
        continue;
      case 'nice':
        rest(skipOptions(argv, 1, NICE_VALUE));
        continue;
      case 'ionice':
        rest(skipOptions(argv, 1, IONICE_VALUE));
        continue;
      case 'stdbuf':
        rest(skipOptions(argv, 1, STDBUF_VALUE));
        continue;
      case 'caffeinate':
        rest(skipOptions(argv, 1, CAFFEINATE_VALUE));
        continue;
      case 'timeout':
      case 'gtimeout':
        rest(skipOptions(argv, 1, TIMEOUT_VALUE) + 1);
        continue;
      case 'exec':
        rest(skipOptions(argv, 1, EXEC_VALUE));
        continue;
      case 'command':
        if (argv.slice(1).some((a) => a === '-v' || a === '-V')) return { argv: [], dynamic: false, env };
        rest(skipOptions(argv, 1));
        continue;
      case 'xargs': {
        const i = skipOptions(argv, 1, XARGS_VALUE);
        if (i >= argv.length) return { argv: ['echo'], dynamic: false, env };
        rest(i);
        continue;
      }
      case 'parallel': {
        const i = skipOptions(argv, 1, new Set(['-j', '--jobs', '-S', '--sshlogin', '--delay', '--timeout']));
        const stop = argv.indexOf(':::', i);
        argv = argv.slice(i, stop < 0 ? undefined : stop);
        dynamic = false;
        continue;
      }
      case 'flock': {
        const i = skipOptions(argv, 1, FLOCK_VALUE) + 1;
        if (argv[i] === '-c' || argv[i] === '--command') {
          runNested(argv[i + 1] ?? '');
          return { argv: [], dynamic: false, env };
        }
        rest(i);
        continue;
      }
      case 'watch': {
        const i = skipOptions(argv, 1, new Set(['-n', '--interval', '-q', '--equexit']));
        runNested(argv.slice(i).join(' '));
        return { argv: [], dynamic: false, env };
      }
      case 'script': {
        const c = argv.findIndex((a) => a === '-c' || a === '--command');
        if (c > 0) runNested(argv[c + 1] ?? '');
        return { argv, dynamic, env };
      }
      case 'su': {
        const c = argv.findIndex((a) => a === '-c' || a === '--command');
        if (c > 0) runNested(argv[c + 1] ?? '');
        return { argv, dynamic, env };
      }
      case 'runuser':
        rest(skipOptions(argv, 1, RUNUSER_VALUE));
        continue;
      case 'chroot':
        rest(skipOptions(argv, 1, new Set(['--userspec', '--groups'])) + 1);
        continue;
      case 'npx':
      case 'pnpx':
      case 'bunx': {
        const c = argv.findIndex((a) => a === '-c' || a === '--call');
        if (c > 0) {
          runNested(argv[c + 1] ?? '');
          return { argv: [], dynamic: false, env };
        }
        rest(skipOptions(argv, 1, NPX_VALUE));
        continue;
      }
      case 'dotenv':
      case 'dotenv-cli': {
        const files: string[] = [];
        let i = 1;
        while (i < argv.length && argv[i] !== '--' && argv[i]!.startsWith('-')) {
          if (argv[i] === '-e' || argv[i] === '-c') files.push(argv[i + 1] ?? '');
          i += DOTENV_VALUE.has(argv[i]!) ? 2 : 1;
        }
        if (argv[i] === '--') i += 1;
        if (files.length) env['DOTENV_FILES'] = files.join(',');
        rest(i);
        continue;
      }
      case 'eval':
        runNested(argv.slice(1).join(' '));
        return { argv, dynamic, env };
      case 'ssh': {
        const host = skipOptions(argv, 1, SSH_VALUE);
        if (host + 1 < argv.length) runNested(argv.slice(host + 1).join(' '));
        return { argv, dynamic, env };
      }
      case 'kubectl':
      case 'oc': {
        const dd = argv.indexOf('--');
        if (argv.includes('exec') && dd > 0)
          extra.push(
            ...nested(
              argv
                .slice(dd + 1)
                .map(quoteArg)
                .join(' '),
              scope,
            ),
          );
        return { argv, dynamic, env };
      }
      case 'docker':
      case 'podman': {
        if (argv[1] === 'exec') {
          const ctr = skipOptions(argv, 2, DOCKER_EXEC_VALUE);
          if (ctr + 1 < argv.length)
            extra.push(
              ...nested(
                argv
                  .slice(ctr + 1)
                  .map(quoteArg)
                  .join(' '),
                scope,
              ),
            );
        }
        return { argv, dynamic, env };
      }
      case 'find': {
        for (let i = 1; i < argv.length; i += 1) {
          if (!['-exec', '-execdir', '-ok', '-okdir'].includes(argv[i]!)) continue;
          let j = i + 1;
          while (j < argv.length && argv[j] !== ';' && argv[j] !== '+') j += 1;
          extra.push(
            ...nested(
              argv
                .slice(i + 1, j)
                .map(quoteArg)
                .join(' '),
              scope,
            ),
          );
          i = j;
        }
        if (argv.includes('-delete')) {
          let j = 1;
          const roots: string[] = [];
          while (j < argv.length && !/^[-(!]/.test(argv[j]!)) roots.push(argv[j++]!);
          extra.push(...nested(['rm', '-r', ...(roots.length ? roots : ['.'])].map(quoteArg).join(' '), scope));
        }
        return { argv, dynamic, env };
      }
      case 'git': {
        const expanded = expandGitAlias(argv, scope, runNested);
        if (expanded === argv) return { argv, dynamic, env };
        argv = expanded;
        continue;
      }
      default:
        break;
    }
    if (prog in RUNNER_SUBCOMMANDS && RUNNER_SUBCOMMANDS[prog]!.includes(argv[1] ?? '')) {
      rest(skipOptions(argv, 2, NPX_VALUE));
      continue;
    }
    if (SHELLS.has(prog)) {
      const script = shellScriptOf(argv);
      if (script.inline !== null) runNested(script.inline);
    }
    return { argv, dynamic, env };
  }
  return { argv, dynamic, env };
}

/** global git options that take a separate value */
const GIT_VALUE_OPTS = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--exec-path']);

/** `git -c alias.p='push -f' p` and aliases set earlier with `git config alias.p …` */
function expandGitAlias(argv: string[], scope: Scope, runNested: (src: string) => void): string[] {
  const local = new Map(scope.gitAliases);
  let i = 1;
  while (i < argv.length) {
    const a = argv[i]!;
    if (GIT_VALUE_OPTS.has(a)) {
      const v = argv[i + 1] ?? '';
      const m = a === '-c' ? /^alias\.([^=]+)=(.*)$/is.exec(v) : null;
      if (m) local.set(m[1]!.toLowerCase(), m[2]!);
      i += 2;
      continue;
    }
    if (a.startsWith('-')) {
      i += 1;
      continue;
    }
    break;
  }
  const sub = argv[i];
  if (sub === 'config') {
    const args = argv.slice(i + 1).filter((x) => !x.startsWith('--'));
    const m = /^alias\.(.+)$/i.exec(args[0] ?? '');
    if (m && args[1] !== undefined) scope.gitAliases.set(m[1]!.toLowerCase(), args.slice(1).join(' '));
    return argv;
  }
  const alias = sub ? local.get(sub.toLowerCase()) : undefined;
  if (alias === undefined) return argv;
  if (alias.startsWith('!')) {
    runNested(
      `${alias.slice(1)} ${argv
        .slice(i + 1)
        .map(quoteArg)
        .join(' ')}`,
    );
    return argv;
  }
  const words = lex(alias).flatMap((t) => (t.t === 'word' ? [literalText(t.word)] : []));
  if (words.length && words[0]!.toLowerCase() === sub!.toLowerCase()) return argv;
  const head = argv.slice(0, i).filter((x, k, all) => !(x === '-c' && /^alias\./i.test(all[k + 1] ?? '')) && !(k > 0 && all[k - 1] === '-c' && /^alias\./i.test(x)));
  return [...head, ...words, ...argv.slice(i + 1)];
}

function evalSimple(raw: RawCommand, scope: Scope, pipeFrom: readonly ShellCommand[]): ShellCommand | null {
  const subs: ShellCommand[] = [];
  const env: Record<string, string> = Object.fromEntries(scope.vars);
  let k = 0;
  const assigned: [string, string][] = [];
  while (k < raw.words.length) {
    const w = raw.words[k]!;
    const first = w.pieces[0];
    const m = first && first.k === 'lit' && !first.quoted ? ASSIGNMENT.exec(first.text) : null;
    if (!m) break;
    const value = expandWord(w, scope, subs, false)
      .map((f) => f.value)
      .join('');
    assigned.push([m[1]!, value.slice(value.indexOf('=') + 1)]);
    k += 1;
  }
  const fields: Field[] = [];
  for (const w of raw.words.slice(k)) fields.push(...expandWord(w, scope, subs, true));
  let stdin: string | null = null;
  for (const r of raw.redirs) {
    if (r.heredoc) stdin = r.heredoc.body;
    else if (r.op === '<<<' && r.target)
      stdin = expandWord(r.target, scope, subs, false)
        .map((f) => f.value)
        .join('');
    else if (r.target) expandWord(r.target, scope, subs, false);
  }
  for (const [name, value] of assigned) env[name] = value;
  while (fields.length && KEYWORDS_SKIP.has(fields[0]!.value)) fields.shift();
  if (fields.length && KEYWORDS_END.has(fields[0]!.value)) fields.shift();
  if (fields.length && (fields[0]!.value === 'for' || fields[0]!.value === 'case' || fields[0]!.value === 'select')) return null;
  if (!fields.length) {
    for (const [name, value] of assigned) scope.vars.set(name, value);
    if (subs.length || stdin !== null) return null;
    return null;
  }
  if (DECLARE_WORDS.has(fields[0]!.value)) {
    for (const f of fields.slice(1)) {
      const m = ASSIGNMENT.exec(f.value);
      if (m) scope.vars.set(m[1]!, f.value.slice(f.value.indexOf('=') + 1));
    }
    return null;
  }
  const extra: ShellCommand[] = [];
  const un = unwrap(
    fields.map((f) => f.value),
    fields[0]!.dynamic,
    env,
    scope,
    extra,
  );
  if (!un.argv.length) return null;
  const cmd: ShellCommand = { argv: un.argv, env: un.env, dynamic: un.dynamic, pipeFrom, stdin, subs: [...subs, ...extra] };
  const prog = baseName(cmd.argv[0]!);
  if (SHELLS.has(prog)) {
    const script = shellScriptOf(cmd.argv);
    if (script.readsStdin) {
      const fromPipe = printedText(pipeFrom.at(-1));
      if (stdin !== null) (cmd.subs as ShellCommand[]).push(...nested(stdin, scope));
      else if (fromPipe !== null) (cmd.subs as ShellCommand[]).push(...nested(fromPipe, scope));
    }
  }
  scope.out.push(cmd);
  if (scope.out.length > MAX_COMMANDS) scope.state.opaque = true;
  return cmd;
}

function parseList(toks: readonly Tok[], start: number, scope: Scope, inParen: boolean, pipeIn: readonly ShellCommand[]): number {
  let pipeline: ShellCommand[] = [...pipeIn];
  let cur: RawCommand = { words: [], redirs: [] };
  const flush = () => {
    if (!cur.words.length && !cur.redirs.length) return;
    const cmd = evalSimple(cur, scope, [...pipeline]);
    if (cmd) pipeline.push(cmd);
    cur = { words: [], redirs: [] };
  };
  let p = start;
  while (p < toks.length) {
    const t = toks[p]!;
    if (t.t === 'word') cur.words.push(t.word);
    else if (t.t === 'redir') cur.redirs.push(t);
    else if (t.op === '(') {
      if (!cur.words.length) {
        const before = scope.out.length;
        p = parseList(toks, p + 1, child(scope), true, [...pipeline]);
        pipeline.push(...scope.out.slice(before));
      }
    } else if (t.op === ')') {
      if (inParen) {
        flush();
        return p;
      }
    } else if (t.op === '|') flush();
    else {
      flush();
      pipeline = [];
    }
    p += 1;
  }
  flush();
  return p;
}

function analyzeInto(src: string, scope: Scope, pipeIn: readonly ShellCommand[]): void {
  if (scope.depth > MAX_DEPTH || src.length > MAX_ANALYZED_COMMAND) {
    scope.state.opaque = true;
    return;
  }
  parseList(lex(src), 0, scope, false, pipeIn);
}

/** Every command a shell would run for `command` (see the file comment). */
export function analyzeShellCommand(command: string): ShellAnalysis {
  const scope: Scope = { vars: new Map(), gitAliases: new Map(), depth: 0, out: [], state: { opaque: false } };
  analyzeInto(command, scope, []);
  return { commands: scope.out, opaque: scope.state.opaque };
}

/** Plain words of a stop-rule pattern, or null when it uses shell syntax (operators, quotes are fine). */
export function patternWords(pattern: string): string[] | null {
  const toks = lex(pattern);
  const words: string[] = [];
  for (const t of toks) {
    if (t.t !== 'word' || t.word.pieces.some((p) => p.k !== 'lit')) return null;
    words.push(literalText(t.word));
  }
  return words;
}

export { baseName as shellProgramName };
