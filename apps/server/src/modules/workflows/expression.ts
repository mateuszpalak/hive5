/**
 * Tiny, safe expression language for workflow conditions (no `eval`, no prototype access).
 *
 *   decision == "approve" && len(steps.review.result) > 0
 *   task.priority in ["high", "urgent"]
 *   output.labels contains "bug" or not context.skipTests
 *
 * Supported:
 * - literals: numbers, 'single' / "double" quoted strings, true, false, null, arrays `[a, b]`
 * - paths: a.b.c, a["key"], a[0]  (missing values resolve to `undefined`, never throw)
 * - operators (lowest → highest precedence):
 *   `||` / `or`, `&&` / `and`, `==` `!=` (`===` `!==` are aliases), `<` `<=` `>` `>=` `in` `contains`
 *   `startsWith` `endsWith` `matches`, `+` `-`, `*` `/` `%`, unary `!` / `not` / `-`
 * - `{{ path }}` is accepted as a path (people copy template syntax into conditions)
 * - functions: len, lower, upper, trim, exists, empty, number, string, bool, includes
 *
 * Identifiers may contain `-` (node ids such as `code-review`), so write subtraction with spaces: `a - 1`.
 */

export type ExprValue = unknown;

export class ExpressionError extends Error {
  override name = 'ExpressionError';
  readonly position: number;
  constructor(message: string, position: number) {
    super(message);
    this.position = position;
  }
}

// ---------------------------------------------------------------------------------------------
// Tokenizer
// ---------------------------------------------------------------------------------------------

type Token =
  | { t: 'num'; v: number; pos: number }
  | { t: 'str'; v: string; pos: number }
  | { t: 'ident'; v: string; pos: number }
  | { t: 'op'; v: string; pos: number }
  | { t: 'eof'; pos: number };

const OPERATORS = ['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '{{', '}}', '<', '>', '!', '+', '-', '*', '/', '%', '(', ')', '[', ']', ',', '.'];
const WORD_OPERATORS = new Set(['and', 'or', 'not', 'in', 'contains', 'startsWith', 'endsWith', 'matches']);

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i]!;
    if (/\s/.test(ch)) {
      i++;
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(src[i + 1] ?? ''))) {
      const m = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i))!;
      tokens.push({ t: 'num', v: Number(m[0]), pos: i });
      i += m[0].length;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const start = i;
      let out = '';
      i++;
      let closed = false;
      while (i < src.length) {
        const c = src[i]!;
        if (c === '\\') {
          const n = src[i + 1];
          if (n === undefined) break;
          out += n === 'n' ? '\n' : n === 't' ? '\t' : n;
          i += 2;
          continue;
        }
        if (c === ch) {
          closed = true;
          i++;
          break;
        }
        out += c;
        i++;
      }
      if (!closed) throw new ExpressionError('Niezamknięty tekst w cudzysłowie', start);
      tokens.push({ t: 'str', v: out, pos: start });
      continue;
    }
    if (/[A-Za-z_$À-ɏ]/.test(ch)) {
      const m = /^[A-Za-z_$À-ɏ][\w$À-ɏ-]*/.exec(src.slice(i))!;
      // a trailing '-' belongs to a minus operator, not to the identifier ("a-1" is rare; "node-id" common)
      let word = m[0];
      while (word.endsWith('-')) word = word.slice(0, -1);
      tokens.push(WORD_OPERATORS.has(word) ? { t: 'op', v: word, pos: i } : { t: 'ident', v: word, pos: i });
      i += word.length;
      continue;
    }
    const op = OPERATORS.find((o) => src.startsWith(o, i));
    if (!op) throw new ExpressionError(`Nieoczekiwany znak „${ch}”`, i);
    tokens.push({ t: 'op', v: op, pos: i });
    i += op.length;
  }
  tokens.push({ t: 'eof', pos: src.length });
  return tokens;
}

// ---------------------------------------------------------------------------------------------
// AST + parser (precedence climbing)
// ---------------------------------------------------------------------------------------------

export type Expr =
  | { k: 'lit'; v: ExprValue }
  | { k: 'path'; root: string; segments: Expr[] }
  | { k: 'array'; items: Expr[] }
  | { k: 'unary'; op: '!' | '-'; arg: Expr }
  | { k: 'binary'; op: string; left: Expr; right: Expr }
  | { k: 'call'; fn: string; args: Expr[] };

const BINARY_PRECEDENCE: Record<string, number> = {
  '||': 1,
  or: 1,
  '&&': 2,
  and: 2,
  '==': 3,
  '!=': 3,
  '===': 3,
  '!==': 3,
  '<': 4,
  '<=': 4,
  '>': 4,
  '>=': 4,
  in: 4,
  contains: 4,
  startsWith: 4,
  endsWith: 4,
  matches: 4,
  '+': 5,
  '-': 5,
  '*': 6,
  '/': 6,
  '%': 6,
};

const FUNCTIONS: Record<string, (...args: ExprValue[]) => ExprValue> = {
  len: (v) => (typeof v === 'string' || Array.isArray(v) ? v.length : isPlainObject(v) ? Object.keys(v).length : 0),
  lower: (v) => toStr(v).toLowerCase(),
  upper: (v) => toStr(v).toUpperCase(),
  trim: (v) => toStr(v).trim(),
  exists: (v) => v !== undefined && v !== null,
  empty: (v) => isEmpty(v),
  number: (v) => {
    const n = Number(v);
    return Number.isNaN(n) ? 0 : n;
  },
  string: (v) => toStr(v),
  bool: (v) => truthy(v),
  includes: (a, b) => containsOp(a, b),
};

class Parser {
  #tokens: Token[];
  #i = 0;
  constructor(tokens: Token[]) {
    this.#tokens = tokens;
  }

  get #peek(): Token {
    return this.#tokens[this.#i]!;
  }

  #next(): Token {
    return this.#tokens[this.#i++]!;
  }

  #isOp(v: string): boolean {
    const t = this.#peek;
    return t.t === 'op' && t.v === v;
  }

  #expect(v: string): void {
    const t = this.#next();
    if (t.t !== 'op' || t.v !== v) throw new ExpressionError(`Oczekiwano „${v}”`, t.pos);
  }

  parse(): Expr {
    const expr = this.#binary(0);
    const t = this.#peek;
    if (t.t !== 'eof') throw new ExpressionError('Nieoczekiwany fragment wyrażenia', t.pos);
    return expr;
  }

  #binary(minPrec: number): Expr {
    let left = this.#unary();
    for (;;) {
      const t = this.#peek;
      if (t.t !== 'op') break;
      // `not in` / `not contains`
      let op = t.v;
      let negate = false;
      if (op === 'not') {
        const after = this.#tokens[this.#i + 1];
        if (after?.t === 'op' && (after.v === 'in' || after.v === 'contains')) {
          negate = true;
          op = after.v;
        } else break;
      }
      const prec = BINARY_PRECEDENCE[op];
      if (prec === undefined || prec < minPrec) break;
      this.#next();
      if (negate) this.#next();
      const right = this.#binary(prec + 1);
      left = { k: 'binary', op: normalizeOp(op), left, right };
      if (negate) left = { k: 'unary', op: '!', arg: left };
    }
    return left;
  }

  #unary(): Expr {
    const t = this.#peek;
    if (t.t === 'op' && (t.v === '!' || t.v === 'not')) {
      this.#next();
      return { k: 'unary', op: '!', arg: this.#unary() };
    }
    if (t.t === 'op' && t.v === '-') {
      this.#next();
      return { k: 'unary', op: '-', arg: this.#unary() };
    }
    return this.#primary();
  }

  #primary(): Expr {
    const t = this.#next();
    switch (t.t) {
      case 'num':
        return { k: 'lit', v: t.v };
      case 'str':
        return { k: 'lit', v: t.v };
      case 'ident': {
        if (t.v === 'true') return { k: 'lit', v: true };
        if (t.v === 'false') return { k: 'lit', v: false };
        if (t.v === 'null') return { k: 'lit', v: null };
        if (t.v === 'undefined') return { k: 'lit', v: undefined };
        if (this.#isOp('(')) {
          const fn = FUNCTIONS[t.v];
          if (!fn || !Object.hasOwn(FUNCTIONS, t.v)) throw new ExpressionError(`Nieznana funkcja „${t.v}”`, t.pos);
          this.#next();
          const args: Expr[] = [];
          if (!this.#isOp(')')) {
            do args.push(this.#binary(0));
            while (this.#isOp(',') && this.#next());
          }
          this.#expect(')');
          return { k: 'call', fn: t.v, args };
        }
        return this.#pathRest(t.v);
      }
      case 'op': {
        if (t.v === '(') {
          const e = this.#binary(0);
          this.#expect(')');
          return e;
        }
        if (t.v === '{{') {
          const e = this.#binary(0);
          this.#expect('}}');
          return e;
        }
        if (t.v === '[') {
          const items: Expr[] = [];
          if (!this.#isOp(']')) {
            do items.push(this.#binary(0));
            while (this.#isOp(',') && this.#next());
          }
          this.#expect(']');
          return { k: 'array', items };
        }
        throw new ExpressionError(`Nieoczekiwany operator „${t.v}”`, t.pos);
      }
      case 'eof':
        throw new ExpressionError('Niekompletne wyrażenie', t.pos);
    }
  }

  #pathRest(root: string): Expr {
    const segments: Expr[] = [];
    for (;;) {
      if (this.#isOp('.')) {
        this.#next();
        const name = this.#next();
        if (name.t === 'ident') segments.push({ k: 'lit', v: name.v });
        else if (name.t === 'num' && Number.isInteger(name.v)) segments.push({ k: 'lit', v: name.v });
        else if (name.t === 'op' && WORD_OPERATORS.has(name.v)) segments.push({ k: 'lit', v: name.v });
        else throw new ExpressionError('Oczekiwano nazwy po „.”', name.pos);
        continue;
      }
      if (this.#isOp('[')) {
        this.#next();
        segments.push(this.#binary(0));
        this.#expect(']');
        continue;
      }
      break;
    }
    return { k: 'path', root, segments };
  }
}

function normalizeOp(op: string): string {
  switch (op) {
    case 'or':
      return '||';
    case 'and':
      return '&&';
    case '===':
      return '==';
    case '!==':
      return '!=';
    default:
      return op;
  }
}

const parseCache = new Map<string, Expr>();

/** Parse an expression (cached). Throws `ExpressionError` with a Polish message. */
export function parseExpression(src: string): Expr {
  const cached = parseCache.get(src);
  if (cached) return cached;
  if (!src.trim()) throw new ExpressionError('Puste wyrażenie', 0);
  const expr = new Parser(tokenize(src)).parse();
  if (parseCache.size > 500) parseCache.clear();
  parseCache.set(src, expr);
  return expr;
}

/** Returns an error message or null when the expression is valid. */
export function checkExpression(src: string): string | null {
  try {
    parseExpression(src);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

// ---------------------------------------------------------------------------------------------
// Evaluation
// ---------------------------------------------------------------------------------------------

const FORBIDDEN_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function getMember(target: unknown, key: unknown): unknown {
  if (target === null || target === undefined) return undefined;
  if (typeof key === 'number' || (typeof key === 'string' && /^\d+$/.test(key))) {
    const idx = Number(key);
    if (Array.isArray(target)) return target[idx < 0 ? target.length + idx : idx];
    if (typeof target === 'string') return target[idx];
  }
  if (typeof key !== 'string' && typeof key !== 'number') return undefined;
  const k = String(key);
  if (FORBIDDEN_KEYS.has(k)) return undefined;
  if (Array.isArray(target) && k === 'length') return target.length;
  if (typeof target === 'string' && k === 'length') return target.length;
  if (isPlainObject(target) && Object.hasOwn(target, k)) return target[k];
  return undefined;
}

/** Resolve a dotted path ("steps.review.output.decision") against a scope. */
export function resolvePath(scope: Record<string, unknown>, path: string): unknown {
  let cur: unknown = scope;
  for (const part of path.split('.').filter(Boolean)) cur = getMember(cur, part);
  return cur;
}

export function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (isPlainObject(v)) return Object.keys(v).length > 0;
  return Boolean(v);
}

function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (Array.isArray(v)) return v.length === 0;
  if (isPlainObject(v)) return Object.keys(v).length === 0;
  return false;
}

export function toStr(v: unknown): string {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return JSON.stringify(v);
}

function looseEquals(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if ((a === null || a === undefined) && (b === null || b === undefined)) return true;
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '') return a === Number(b);
  if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '') return b === Number(a);
  if (typeof a === 'boolean' && typeof b === 'string') return String(a) === b.toLowerCase();
  if (typeof b === 'boolean' && typeof a === 'string') return String(b) === a.toLowerCase();
  if (typeof a === 'object' && typeof b === 'object' && a && b) return JSON.stringify(a) === JSON.stringify(b);
  return false;
}

function containsOp(haystack: unknown, needle: unknown): boolean {
  if (Array.isArray(haystack)) return haystack.some((h) => looseEquals(h, needle));
  if (typeof haystack === 'string') return haystack.toLowerCase().includes(toStr(needle).toLowerCase());
  if (isPlainObject(haystack)) return typeof needle === 'string' && Object.hasOwn(haystack, needle);
  return false;
}

function compare(a: unknown, b: unknown): number | null {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const na = typeof a === 'string' && a.trim() !== '' ? Number(a) : typeof a === 'number' ? a : NaN;
  const nb = typeof b === 'string' && b.trim() !== '' ? Number(b) : typeof b === 'number' ? b : NaN;
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb;
  if (typeof a === 'string' && typeof b === 'string') return a.localeCompare(b);
  return null;
}

function num(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isNaN(n) ? 0 : n;
}

function evalNode(e: Expr, scope: Record<string, unknown>): unknown {
  switch (e.k) {
    case 'lit':
      return e.v;
    case 'array':
      return e.items.map((it) => evalNode(it, scope));
    case 'path': {
      let cur = getMember(scope, e.root);
      for (const seg of e.segments) cur = getMember(cur, evalNode(seg, scope));
      return cur;
    }
    case 'unary':
      return e.op === '!' ? !truthy(evalNode(e.arg, scope)) : -num(evalNode(e.arg, scope));
    case 'call':
      return FUNCTIONS[e.fn]!(...e.args.map((a) => evalNode(a, scope)));
    case 'binary': {
      if (e.op === '&&') {
        const l = evalNode(e.left, scope);
        return truthy(l) ? evalNode(e.right, scope) : l;
      }
      if (e.op === '||') {
        const l = evalNode(e.left, scope);
        return truthy(l) ? l : evalNode(e.right, scope);
      }
      const l = evalNode(e.left, scope);
      const r = evalNode(e.right, scope);
      switch (e.op) {
        case '==':
          return looseEquals(l, r);
        case '!=':
          return !looseEquals(l, r);
        case '<':
        case '<=':
        case '>':
        case '>=': {
          const c = compare(l, r);
          if (c === null) return false;
          return e.op === '<' ? c < 0 : e.op === '<=' ? c <= 0 : e.op === '>' ? c > 0 : c >= 0;
        }
        case 'in':
          return containsOp(r, l);
        case 'contains':
          return containsOp(l, r);
        case 'startsWith':
          return toStr(l).toLowerCase().startsWith(toStr(r).toLowerCase());
        case 'endsWith':
          return toStr(l).toLowerCase().endsWith(toStr(r).toLowerCase());
        case 'matches': {
          const pattern = toStr(r);
          if (pattern.length > 200) return false;
          try {
            return new RegExp(pattern, 'i').test(toStr(l));
          } catch {
            return false;
          }
        }
        case '+':
          return typeof l === 'number' && typeof r === 'number' ? l + r : typeof l === 'string' || typeof r === 'string' ? toStr(l) + toStr(r) : num(l) + num(r);
        case '-':
          return num(l) - num(r);
        case '*':
          return num(l) * num(r);
        case '/':
          return num(r) === 0 ? 0 : num(l) / num(r);
        case '%':
          return num(r) === 0 ? 0 : num(l) % num(r);
        default:
          throw new ExpressionError(`Nieznany operator ${e.op}`, 0);
      }
    }
  }
}

/** Evaluate an expression against a scope. Throws `ExpressionError` on syntax errors. */
export function evaluate(src: string, scope: Record<string, unknown>): unknown {
  return evalNode(parseExpression(src), scope);
}

/** Evaluate to a boolean (truthiness rules: empty arrays/objects/strings are false). */
export function evaluateBool(src: string, scope: Record<string, unknown>): boolean {
  return truthy(evaluate(src, scope));
}
