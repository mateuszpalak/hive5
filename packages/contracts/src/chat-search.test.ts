import { describe, expect, it } from 'vitest';
import { activeOperator, chatSearchFilters, chatSearchParamsSchema, dateSuggestions, dateWindow, freeText, isEmptyChatSearch, parseChatSearch, parseSearchDate } from './chat-search.ts';

const NOW = new Date(2026, 10, 28, 15, 30); // 28 Nov 2026, local time

describe('parseChatSearch', () => {
  it('splits operators, phrases, exclusions and words', () => {
    const p = parseChatSearch('wdrożenie from:@ala in:#ogólny has:link "baza danych" -test before:wczoraj');
    expect(p.tokens.map((t) => [t.op, t.value])).toEqual([
      ['from', '@ala'],
      ['in', '#ogólny'],
      ['has', 'link'],
      ['before', 'wczoraj'],
    ]);
    expect(p.terms).toEqual(['wdrożenie']);
    expect(p.phrases).toEqual(['baza danych']);
    expect(p.excludes).toEqual(['test']);
    expect(freeText(p)).toBe('wdrożenie "baza danych" -test');
  });

  it('accepts Polish aliases and quoted values', () => {
    const p = parseChatSearch('autor:"Ala Smoke" przed:12.03.2026 ma:plik od:7d');
    expect(p.tokens.map((t) => [t.op, t.value])).toEqual([
      ['from', 'Ala Smoke'],
      ['before', '12.03.2026'],
      ['has', 'plik'],
      ['after', '7d'],
    ]);
  });

  it('leaves unknown prefixes and URLs as text', () => {
    const p = parseChatSearch('https://example.com foo:bar');
    expect(p.tokens).toEqual([]);
    expect(p.terms).toEqual(['https://example.com', 'foo:bar']);
  });

  it('finds the operator under the caret', () => {
    expect(activeOperator('wdrożenie from:@al')).toMatchObject({ op: 'from', value: '@al', start: 10 });
    expect(activeOperator('has:')).toMatchObject({ op: 'has', value: '' });
    expect(activeOperator('has:link ')).toBeNull();
    expect(activeOperator('słowo')).toBeNull();
  });
});

describe('parseSearchDate', () => {
  const ymd = (d: Date) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  it.each([
    ['dziś', '2026-11-28', 'dziś'],
    ['wczoraj', '2026-11-27', 'wczoraj'],
    ['przedwczoraj', '2026-11-26', 'przedwczoraj'],
    ['7d', '2026-11-21', '7 dni temu'],
    ['1d', '2026-11-27', '1 dzień temu'],
    ['2t', '2026-11-14', '2 tygodnie temu'],
    ['3m', '2026-8-28', '3 miesiące temu'],
    ['12.03.2026', '2026-3-12', '12 mar 2026'],
    ['2026-03-12', '2026-3-12', '12 mar 2026'],
    ['12.03', '2026-3-12', '12 mar 2026'],
    ['12-marca', '2026-3-12', '12 mar 2026'],
    ['12 marca 2025', '2025-3-12', '12 mar 2025'],
    ['marzec', '2026-3-1', 'marzec 2026'],
    ['grudzień', '2025-12-1', 'grudzień 2025'],
    ['03.2026', '2026-3-1', 'marzec 2026'],
    ['2025', '2025-1-1', '2025'],
  ])('%s', (value, from, label) => {
    const r = parseSearchDate(value, NOW);
    expect(r && ymd(r.from)).toBe(from);
    expect(r?.label).toBe(label);
  });

  it('rejects nonsense', () => {
    for (const v of ['31.02.2026', 'jutro?', '13.2026', 'abc', '']) expect(parseSearchDate(v, NOW)).toBeNull();
  });

  it('months and years cover their whole range', () => {
    const r = parseSearchDate('marzec', NOW)!;
    expect(r.to).toEqual(new Date(2026, 3, 1));
  });

  it('suggests dates for a partial value', () => {
    expect(dateSuggestions('', NOW).map((s) => s.value)).toEqual(['dziś', 'wczoraj', '7d', '30d', '3m']);
    expect(dateSuggestions('mar', NOW)[0]).toEqual({ value: 'mar', label: 'marzec 2026' });
    expect(dateSuggestions('wcz', NOW).map((s) => s.value)).toEqual(['wczoraj']);
  });
});

describe('dateWindow', () => {
  it('intersects after / before / on', () => {
    const r = (v: string) => parseSearchDate(v, NOW)!;
    const w = dateWindow([
      { op: 'after', range: r('2026-03-01') },
      { op: 'on', range: r('2026-03-12') },
      { op: 'before', range: r('2026-04-01') },
    ]);
    expect(w.after).toEqual(new Date(2026, 2, 12));
    expect(w.before).toEqual(new Date(2026, 2, 13));
  });
});

describe('chatSearchFilters', () => {
  it('merges params with operators typed into q', () => {
    const params = chatSearchParamsSchema.parse({
      q: 'deploy has:link is:wątek after:2026-03-01 from:@ala',
      from: 'user:11111111-1111-4111-8111-111111111111',
      in: '22222222-2222-4222-8222-222222222222',
      has: 'plik',
      before: '2026-04-01T00:00:00.000Z',
    });
    const f = chatSearchFilters(params, NOW);
    expect(f.terms).toEqual(['deploy']);
    expect(f.has.sort()).toEqual(['link', 'plik']);
    expect(f.is).toEqual(['wątek']);
    expect(f.from).toEqual([{ kind: 'user', id: '11111111-1111-4111-8111-111111111111' }]);
    expect(f.channelIds).toEqual(['22222222-2222-4222-8222-222222222222']);
    expect(f.after).toEqual(new Date(2026, 2, 1));
    expect(f.before?.toISOString()).toBe('2026-04-01T00:00:00.000Z');
    expect(isEmptyChatSearch(f)).toBe(false);
  });

  it('rejects malformed lists', () => {
    expect(() => chatSearchParamsSchema.parse({ has: 'link,nope' })).toThrow();
    expect(() => chatSearchParamsSchema.parse({ from: 'bot:123' })).toThrow();
    expect(isEmptyChatSearch(chatSearchFilters(chatSearchParamsSchema.parse({ q: '  ' })))).toBe(true);
  });
});
