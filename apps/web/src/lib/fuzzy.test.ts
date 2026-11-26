import { describe, expect, it } from 'vitest';
import { foldText, fuzzyScore, fuzzyScoreAny } from './fuzzy';

describe('foldText', () => {
  it('folds Polish diacritics and case', () => {
    expect(foldText('Zażółć GĘŚLĄ jaźń')).toBe('zazolc gesla jazn');
    expect(foldText('Łódź')).toBe('lodz');
  });
});

describe('fuzzyScore', () => {
  it('matches without diacritics in either direction', () => {
    expect(fuzzyScore('lodz', 'Łódź')).toBe(1);
    expect(fuzzyScore('żółw', 'zolwie sprawy')).toBeGreaterThan(0.8);
  });

  it('ranks exact > prefix > word prefix > substring > subsequence', () => {
    const exact = fuzzyScore('ogolny', 'ogólny')!;
    const prefix = fuzzyScore('ogo', 'ogólny')!;
    const word = fuzzyScore('sprz', 'dział sprzedaży')!;
    const sub = fuzzyScore('daz', 'sprzedaży')!;
    const subseq = fuzzyScore('spdz', 'sprzedaży')!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(word);
    expect(word).toBeGreaterThan(sub);
    expect(sub).toBeGreaterThan(subseq);
    expect(subseq).toBeGreaterThan(0);
  });

  it('requires every token and rejects non-matches', () => {
    expect(fuzzyScore('front rel', 'frontend-release')).not.toBeNull();
    expect(fuzzyScore('front xyz', 'frontend-release')).toBeNull();
    expect(fuzzyScore('q', 'frontend')).toBeNull();
    expect(fuzzyScore('', 'anything')).toBe(0);
  });

  it('prefers tight subsequences', () => {
    expect(fuzzyScore('abc', 'a_b_c')!).toBeGreaterThan(fuzzyScore('abc', 'a______b______c')!);
  });
});

describe('fuzzyScoreAny', () => {
  it('uses keywords with a slightly lower weight and combines label + keywords', () => {
    expect(fuzzyScoreAny('reviewer', 'Recenzent', ['reviewer'])).toBeCloseTo(0.9);
    expect(fuzzyScoreAny('recenzent', 'Recenzent', ['reviewer'])).toBe(1);
    expect(fuzzyScoreAny('sklep logowanie', 'Błąd logowania', ['Sklep'])).not.toBeNull();
    expect(fuzzyScoreAny('nic', 'Błąd logowania', ['Sklep'])).toBeNull();
  });
});
