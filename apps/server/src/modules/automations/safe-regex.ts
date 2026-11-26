import { Worker } from 'node:worker_threads';

/**
 * Regular expressions from automation filters are written by any org member and run against
 * webhook/chat payloads. V8's backtracking engine can take exponential time (`^(a+)+$` on
 * "aaaa…!"), which would freeze the whole server. Patterns are therefore:
 *
 * 1. statically limited (length, no backreferences/lookbehind, no quantified groups that
 *    contain quantifiers or alternation — the classic "star height > 1" shapes), and
 * 2. executed in a worker thread with a hard time budget: the main thread waits synchronously
 *    (Atomics.wait) and terminates the worker when the budget is exceeded (the match counts as
 *    "no match").
 */

export const MAX_PATTERN_LENGTH = 300;
export const MAX_INPUT_LENGTH = 20_000;
export const DEFAULT_BUDGET_MS = 100;

/** Returns a Polish error message when the pattern is not allowed, otherwise null. */
export function checkPattern(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) return `Wyrażenie regularne jest za długie (maks. ${MAX_PATTERN_LENGTH} znaków)`;
  try {
    new RegExp(pattern, 'iu');
  } catch {
    return 'Niepoprawne wyrażenie regularne';
  }
  if (/\\[1-9]|\\k</.test(pattern)) return 'Odwołania wsteczne (\\1, \\k<…>) nie są dozwolone w filtrach';
  if (/\(\?<[=!]/.test(pattern)) return 'Lookbehind nie jest dozwolony w filtrach';
  if (hasNestedQuantifier(pattern)) return 'Zagnieżdżone kwantyfikatory (np. (a+)+) nie są dozwolone — mogą zablokować serwer';
  return null;
}

/** Detect a quantified group whose body contains a quantifier or an alternation. */
export function hasNestedQuantifier(pattern: string): boolean {
  interface Frame {
    quantified: boolean; // body contains a quantifier
    alternation: boolean;
  }
  const stack: Frame[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '\\') {
      i++;
      // an escaped atom followed by a quantifier still counts as a quantifier in the group
      if (isQuantifierAt(pattern, i + 1) && stack.length) stack[stack.length - 1]!.quantified = true;
      continue;
    }
    if (inClass) {
      if (c === ']') {
        inClass = false;
        if (isQuantifierAt(pattern, i + 1) && stack.length) stack[stack.length - 1]!.quantified = true;
      }
      continue;
    }
    if (c === '[') {
      inClass = true;
      continue;
    }
    if (c === '(') {
      stack.push({ quantified: false, alternation: false });
      continue;
    }
    if (c === '|') {
      if (stack.length) stack[stack.length - 1]!.alternation = true;
      continue;
    }
    if (c === ')') {
      const frame = stack.pop();
      const quantifiedGroup = isQuantifierAt(pattern, i + 1);
      if (frame && quantifiedGroup && (frame.quantified || frame.alternation)) return true;
      // the group itself is a quantified atom inside its parent
      if (stack.length && (quantifiedGroup || frame?.quantified)) stack[stack.length - 1]!.quantified = true;
      continue;
    }
    if ((c === '*' || c === '+' || c === '?' || c === '{') && stack.length) {
      if (c === '?' && pattern[i - 1] === '(') continue;
      stack[stack.length - 1]!.quantified = true;
    }
  }
  return false;
}

function isQuantifierAt(p: string, i: number): boolean {
  const c = p[i];
  if (c === '*' || c === '+' || c === '?') return true;
  return c === '{' && /^\{\d+(,\d*)?\}/.test(p.slice(i));
}

const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
const state = new Int32Array(workerData.shared);
const cache = new Map();
parentPort.on('message', ({ seq, pattern, input }) => {
  let result = 0;
  try {
    let re = cache.get(pattern);
    if (!re) {
      re = new RegExp(pattern, 'iu');
      if (cache.size > 500) cache.clear();
      cache.set(pattern, re);
    }
    result = re.test(input) ? 1 : 0;
  } catch {
    result = -1;
  }
  Atomics.store(state, 1, result);
  Atomics.store(state, 0, seq);
  Atomics.notify(state, 0);
});
`;

/** Executes regex tests in a worker with a synchronous time budget. */
export class RegexSandbox {
  #worker: Worker | null = null;
  #state: Int32Array | null = null;
  #seq = 0;
  readonly #budgetMs: number;
  /** called when a pattern exceeded its budget */
  onTimeout: ((pattern: string) => void) | null = null;

  constructor(opts: { budgetMs?: number } = {}) {
    this.#budgetMs = opts.budgetMs ?? DEFAULT_BUDGET_MS;
  }

  #ensure(): { worker: Worker; state: Int32Array } {
    if (this.#worker && this.#state) return { worker: this.#worker, state: this.#state };
    const shared = new SharedArrayBuffer(8);
    const worker = new Worker(WORKER_SOURCE, { eval: true, workerData: { shared }, resourceLimits: { maxOldGenerationSizeMb: 64 } });
    worker.unref();
    worker.on('error', () => this.#reset());
    this.#worker = worker;
    this.#state = new Int32Array(shared);
    this.#seq = 0;
    return { worker, state: this.#state };
  }

  #reset(): void {
    const w = this.#worker;
    this.#worker = null;
    this.#state = null;
    void w?.terminate().catch(() => {});
  }

  /** true/false = match result; false also when the pattern is invalid/forbidden or timed out. */
  test(pattern: string, input: string): boolean {
    if (checkPattern(pattern)) return false;
    const text = input.length > MAX_INPUT_LENGTH ? input.slice(0, MAX_INPUT_LENGTH) : input;
    const { worker, state } = this.#ensure();
    const seq = (this.#seq = (this.#seq % 1_000_000_000) + 1);
    worker.postMessage({ seq, pattern, input: text });
    // the first call also pays for the worker start-up
    const deadline = Date.now() + (seq === 1 ? this.#budgetMs + 2000 : this.#budgetMs);
    while (Atomics.load(state, 0) !== seq) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        this.#reset();
        this.onTimeout?.(pattern);
        return false;
      }
      Atomics.wait(state, 0, Atomics.load(state, 0), remaining);
    }
    return Atomics.load(state, 1) === 1;
  }

  close(): void {
    this.#reset();
  }
}

/** Shared sandbox for the automations engine. */
export const regexSandbox = new RegexSandbox();
