import { scanOptions } from './shell-options.ts';
import { ASSIGNMENT, baseName } from './shell-words.ts';
import { isWrapper, readsScriptFromStdin, unwrapOnce, type WrapperStep } from './shell-wrappers.ts';

export interface ShellCommand {
  readonly argv: readonly string[];
  readonly env: Readonly<Record<string, string>>;
  readonly dynamic: boolean;
  readonly pipeFrom: readonly ShellCommand[];
  readonly stdin: string | null;
  readonly subs: readonly ShellCommand[];
}

export interface ShellAnalysis {
  readonly commands: readonly ShellCommand[];
  readonly opaque: boolean;
}

export const MAX_ANALYZED_COMMAND = 100_000;
const MAX_DEPTH = 8;
const MAX_COMMANDS = 400;
const MAX_UNWRAP = 16;
const MAX_WORK = 1_000_000;
const WORK_PER_ANALYSIS = 100;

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

function literalWords(src: string): string[] {
  return lex(src).flatMap((t) => (t.t === 'word' ? [literalText(t.word)] : []));
}

interface Scope {
  vars: Map<string, string>;
  gitAliases: Map<string, string>;
  depth: number;
  out: ShellCommand[];
  state: { opaque: boolean; work: number };
}

interface Field {
  value: string;
  dynamic: boolean;
}

interface RawCommand {
  words: Word[];
  redirs: Extract<Tok, { t: 'redir' }>[];
}

function child(scope: Scope): Scope {
  return { vars: new Map(scope.vars), gitAliases: new Map(scope.gitAliases), depth: scope.depth + 1, out: scope.out, state: scope.state };
}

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
      const printed = inner.length === 1 && !inner[0]!.dynamic ? printedText(inner[0]) : null;
      if (printed !== null) add(printed.replace(/\n+$/, ''), !p.quoted, false);
      else add('$(…)', false, true);
    }
  }
  if (cur) fields.push(cur);
  return fields;
}

const DECLARE_WORDS = new Set(['export', 'declare', 'typeset', 'local', 'readonly']);
const KEYWORDS_SKIP = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', 'time', 'coproc']);
const KEYWORDS_END = new Set(['fi', 'done', 'esac', '}', 'in']);

function printedText(cmd: ShellCommand | undefined): string | null {
  if (!cmd) return null;
  const p = baseName(cmd.argv[0] ?? '');
  if (p === 'echo') return cmd.argv.slice(scanOptions(cmd.argv, 1).end).join(' ');
  if (p === 'printf') return cmd.argv.slice(1).join(' ').replace(/\\n/g, '\n');
  if (p === 'cat' && cmd.stdin !== null) return cmd.stdin;
  return null;
}

interface Unwrapped {
  argv: readonly string[];
  dynamic: boolean;
  env: Record<string, string>;
  kept: readonly (readonly string[])[];
}

const UNRESOLVED_PROGRAM = /\$./;

function unwrap(argvIn: readonly string[], dynIn: boolean, envIn: Record<string, string>, scope: Scope, extra: ShellCommand[]): Unwrapped {
  const env = { ...envIn };
  const kept: (readonly string[])[] = [];
  const runNested = (src: string) => extra.push(...nested(src, scope));
  let step: WrapperStep = { argv: argvIn, dynamic: dynIn, done: false };
  for (let round = 0; round < MAX_UNWRAP && step.argv.length && !step.done; round += 1) {
    step = unwrapOnce({ argv: step.argv, dynamic: step.dynamic, env, gitAliases: scope.gitAliases, literalWords, runNested, keepWrapper: (argv) => kept.push(argv) });
  }
  if (!step.done && isWrapper(step.argv[0] ?? '')) scope.state.opaque = true;
  return { argv: step.argv, dynamic: step.dynamic || UNRESOLVED_PROGRAM.test(step.argv[0] ?? ''), env, kept };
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
  const hasTimeOptions = () => fields[0]!.value === 'time' && (fields[1]?.value.startsWith('-') ?? false);
  while (fields.length && KEYWORDS_SKIP.has(fields[0]!.value) && !hasTimeOptions()) fields.shift();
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
  const report = (argv: readonly string[], dynamic: boolean): ShellCommand => {
    const cmd = { argv, env: un.env, dynamic, pipeFrom, stdin, subs: [...subs, ...extra] };
    if (readsScriptFromStdin(argv)) {
      const script = stdin ?? printedText(pipeFrom.at(-1));
      if (script !== null) cmd.subs.push(...nested(script, scope));
    }
    scope.out.push(cmd);
    return cmd;
  };
  const cmd = un.argv.length ? report(un.argv, un.dynamic) : null;
  for (const argv of un.kept) report(argv, false);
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
  scope.state.work += src.length + WORK_PER_ANALYSIS;
  if (scope.state.work > MAX_WORK || scope.depth > MAX_DEPTH || src.length > MAX_ANALYZED_COMMAND) {
    scope.state.opaque = true;
    return;
  }
  parseList(lex(src), 0, scope, false, pipeIn);
}

export function analyzeShellCommand(command: string): ShellAnalysis {
  const scope: Scope = { vars: new Map(), gitAliases: new Map(), depth: 0, out: [], state: { opaque: false, work: 0 } };
  analyzeInto(command, scope, []);
  return { commands: scope.out, opaque: scope.state.opaque };
}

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
