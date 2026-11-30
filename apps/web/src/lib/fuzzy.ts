/**
 * Fuzzy matching for the ⌘K palette (PLAN §15.1 p.1). Polish-aware: diacritics are folded
 * ("zadanie" finds "Żądanie", "lodz" finds "Łódź"), case is ignored.
 *
 * Score (higher = better, null = no match), per query token, best of:
 *   exact text 1.0 · prefix of the text 0.9 · prefix of a word 0.75 · substring 0.55 ·
 *   subsequence (letters in order) 0.1–0.35 depending on how tight the match is.
 * Every query token must match somewhere; the final score is the average.
 */

const EXTRA_FOLDS: Record<string, string> = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe' };

/** Lowercase and strip diacritics (NFD + combining marks, plus letters NFD leaves intact, e.g. ł). */
export function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[łđøßæœ]/g, (c) => EXTRA_FOLDS[c] ?? c);
}

const WORD_SPLIT = /[\s\-_/.#@:,()[\]]+/;

function subsequenceScore(token: string, text: string): number | null {
  let ti = 0;
  let first = -1;
  let last = -1;
  for (let i = 0; i < text.length && ti < token.length; i++) {
    if (text[i] === token[ti]) {
      if (first < 0) first = i;
      last = i;
      ti++;
    }
  }
  if (ti < token.length) return null;
  const span = last - first + 1;
  const tightness = token.length / span; // 1 = contiguous
  return 0.1 + 0.25 * tightness;
}

function tokenScore(token: string, text: string, words: string[]): number | null {
  if (text === token) return 1;
  if (text.startsWith(token)) return 0.9;
  if (words.some((w) => w.startsWith(token))) return 0.75;
  if (text.includes(token)) return 0.55;
  if (token.length < 2) return null; // single letters only match as prefix/substring
  return subsequenceScore(token, text);
}

/** Score `text` against `query` (null = no match; empty query matches everything with 0). */
export function fuzzyScore(query: string, text: string): number | null {
  const q = foldText(query).trim();
  if (!q) return 0;
  const t = foldText(text);
  const words = t.split(WORD_SPLIT).filter(Boolean);
  const tokens = q.split(/\s+/).filter(Boolean);
  let total = 0;
  for (const token of tokens) {
    const s = tokenScore(token, t, words);
    if (s === null) return null;
    total += s;
  }
  return total / tokens.length;
}

/** Best score over the main label (full weight) and extra keywords (slightly lower weight). */
export function fuzzyScoreAny(query: string, label: string, keywords: readonly string[] = []): number | null {
  const main = fuzzyScore(query, label);
  let best = main;
  for (const k of keywords) {
    const s = fuzzyScore(query, k);
    if (s !== null && (best === null || s * 0.9 > best)) best = s * 0.9;
  }
  // tokens split between the label and keywords ("zadania sklep" → label + project keyword)
  if (best === null && keywords.length) {
    const s = fuzzyScore(query, [label, ...keywords].join(' '));
    if (s !== null) best = s * 0.8;
  }
  return best;
}
