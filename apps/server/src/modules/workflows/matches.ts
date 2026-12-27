import type { Id } from '@hive/contracts';
import { regexSandbox, type RegexMatcher, type RegexOutcome } from '../../sdk.ts';
import { ExpressionError, type MatchText } from './expression.ts';

const MATCH_MS = 500;
const TOTAL_MS = 1000;

export function runMatcher(orgId: Id): RegexMatcher {
  return regexSandbox.matcher({ lane: orgId, flags: 'i', matchMs: MATCH_MS, totalMs: TOTAL_MS });
}

export async function withMatches<T>(matcher: RegexMatcher, compute: (match: MatchText) => T): Promise<T> {
  const known = new Map<string, Map<string, RegexOutcome>>();
  for (;;) {
    const asked: { pattern: string; text: string }[] = [];
    const match: MatchText = (pattern, text) => {
      const outcome = known.get(pattern)?.get(text);
      if (outcome === undefined) asked.push({ pattern, text });
      if (outcome === 'timeout') throw new ExpressionError(`The regular expression "${pattern}" took too long`, 0);
      return outcome === 'match';
    };
    try {
      const value = compute(match);
      if (!asked.length) return value;
    } catch (err) {
      if (!asked.length) throw err;
    }
    for (const { pattern, text } of asked) {
      const outcomes = known.get(pattern) ?? new Map<string, RegexOutcome>();
      known.set(pattern, outcomes);
      if (!outcomes.has(text)) outcomes.set(text, await matcher(pattern, text));
    }
  }
}
