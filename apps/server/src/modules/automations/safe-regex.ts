import type { Id } from '@hive/contracts';
import { regexSandbox, type RegexMatcher } from '../../sdk.ts';

export const MAX_PATTERN_LENGTH = 300;
export const MAX_INPUT_LENGTH = 20_000;
const MATCH_MS = 100;
const FILTER_MS = 250;

export function checkPattern(pattern: string): string | null {
  if (pattern.length > MAX_PATTERN_LENGTH) return `The regular expression is too long (max ${MAX_PATTERN_LENGTH} characters)`;
  try {
    new RegExp(pattern, 'iu');
  } catch {
    return 'Invalid regular expression';
  }
  if (/\\[1-9]|\\k</.test(pattern)) return 'Back references (\\1, \\k<…>) are not allowed in filters';
  if (/\(\?<[=!]/.test(pattern)) return 'Lookbehind is not allowed in filters';
  if (hasNestedQuantifier(pattern)) return 'Nested quantifiers (e.g. (a+)+) are not allowed; they can block the server';
  return null;
}

export function hasNestedQuantifier(pattern: string): boolean {
  interface Frame {
    quantified: boolean;
    alternation: boolean;
  }
  const stack: Frame[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]!;
    if (c === '\\') {
      i++;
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

export function filterMatcher(orgId: Id): RegexMatcher {
  const match = regexSandbox.matcher({ lane: orgId, flags: 'iu', matchMs: MATCH_MS, totalMs: FILTER_MS });
  return async (pattern, input) => (checkPattern(pattern) ? 'invalid' : match(pattern, input.slice(0, MAX_INPUT_LENGTH)));
}
