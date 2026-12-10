const EXTRA_FOLDS: Record<string, string> = { ł: 'l', đ: 'd', ø: 'o', ß: 'ss', æ: 'ae', œ: 'oe' };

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
  const tightness = token.length / span;
  return 0.1 + 0.25 * tightness;
}

function tokenScore(token: string, text: string, words: string[]): number | null {
  if (text === token) return 1;
  if (text.startsWith(token)) return 0.9;
  if (words.some((w) => w.startsWith(token))) return 0.75;
  if (text.includes(token)) return 0.55;
  if (token.length < 2) return null;
  return subsequenceScore(token, text);
}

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

export function fuzzyScoreAny(query: string, label: string, keywords: readonly string[] = []): number | null {
  const main = fuzzyScore(query, label);
  let best = main;
  for (const k of keywords) {
    const s = fuzzyScore(query, k);
    if (s !== null && (best === null || s * 0.9 > best)) best = s * 0.9;
  }
  if (best === null && keywords.length) {
    const s = fuzzyScore(query, [label, ...keywords].join(' '));
    if (s !== null) best = s * 0.8;
  }
  return best;
}
