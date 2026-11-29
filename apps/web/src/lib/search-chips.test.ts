import { describe, expect, it } from 'vitest';
import { absorbOperators, addChip, applySuggestion, chatSearchQuery, chipSuggestions, chipText, normalizeHandle, resolveToken, type ChipContext, type SearchChip } from './search-chips';

const ME = 'u-me';
const ctx: ChipContext = {
  me: ME,
  now: new Date(2026, 10, 28, 12),
  directory: {
    users: [
      { id: ME, name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null },
      { id: 'u-bob', name: 'Bob Nowak', email: 'bob@example.com', avatarUrl: null },
      { id: 'u-lukasz', name: 'Łukasz Żak', email: 'lz@example.com', avatarUrl: null },
    ],
    agents: [{ id: 'a-rev', slug: 'reviewer', name: 'Code Reviewer', avatar: '🤖' }],
  },
  channels: [
    { id: 'c-gen', name: 'ogólny', kind: 'public' },
    { id: 'c-dev', name: 'dev', kind: 'private' },
    { id: 'c-old', name: 'stary', kind: 'public', archivedAt: '2026-01-01T00:00:00Z' },
    {
      id: 'c-dm-bob',
      name: '',
      kind: 'dm',
      members: [
        { kind: 'user', id: ME },
        { kind: 'user', id: 'u-bob' },
      ],
    },
    {
      id: 'c-dm-rev',
      name: '',
      kind: 'dm',
      members: [
        { kind: 'user', id: ME },
        { kind: 'agent', id: 'a-rev' },
      ],
    },
    {
      id: 'c-group',
      name: '',
      kind: 'group_dm',
      members: [
        { kind: 'user', id: ME },
        { kind: 'user', id: 'u-bob' },
        { kind: 'agent', id: 'a-rev' },
      ],
    },
  ],
};

describe('resolveToken', () => {
  it('resolves people and agents by name, email or slug', () => {
    expect(resolveToken({ op: 'from', value: '@bob' }, ctx)).toMatchObject({ ref: { kind: 'user', id: 'u-bob' }, label: 'Bob Nowak' });
    expect(resolveToken({ op: 'from', value: '@lukaszzak' }, ctx)).toMatchObject({ ref: { id: 'u-lukasz' } });
    expect(resolveToken({ op: 'from', value: '@reviewer' }, ctx)).toMatchObject({ ref: { kind: 'agent', id: 'a-rev' }, avatar: { kind: 'agent', slug: 'reviewer' } });
    expect(resolveToken({ op: 'from', value: '@ja' }, ctx)).toMatchObject({ ref: { id: ME } });
    expect(resolveToken({ op: 'from', value: '@nikt' }, ctx)).toBeNull();
  });

  it('resolves channels and 1:1 DMs', () => {
    expect(resolveToken({ op: 'in', value: '#ogólny' }, ctx)).toMatchObject({ channelId: 'c-gen', label: '#ogólny' });
    expect(resolveToken({ op: 'in', value: '#ogolny' }, ctx)).toMatchObject({ channelId: 'c-gen' });
    expect(resolveToken({ op: 'in', value: '@bob' }, ctx)).toMatchObject({ channelId: 'c-dm-bob', label: 'Bob Nowak', channelKind: 'dm' });
    expect(resolveToken({ op: 'in', value: '#stary' }, ctx)).toBeNull();
  });

  it('resolves has / is / dates', () => {
    expect(resolveToken({ op: 'has', value: 'pliki' }, ctx)).toEqual({ op: 'has', value: 'plik' });
    expect(resolveToken({ op: 'is', value: 'watek' }, ctx)).toEqual({ op: 'is', value: 'wątek' });
    expect(resolveToken({ op: 'after', value: '7d' }, ctx)).toEqual({ op: 'after', value: '7d', label: '7 dni temu' });
    expect(resolveToken({ op: 'before', value: 'jutro' }, ctx)).toBeNull();
  });
});

describe('absorbOperators', () => {
  it('moves resolved operators into chips and keeps the rest of the text', () => {
    const r = absorbOperators('raport from:@bob "baza danych" has:link in:#nic -test ', [], ctx);
    expect(r.chips.map((c) => c.op)).toEqual(['from', 'has']);
    expect(r.text).toBe('raport "baza danych" in:#nic -test ');
    expect(r.unresolved.map((t) => t.raw)).toEqual(['in:#nic']);
  });

  it('leaves the operator being typed alone', () => {
    const r = absorbOperators('has:link from:@bo', [], ctx, { keepActive: true });
    expect(r.chips).toEqual([{ op: 'has', value: 'link' }]);
    expect(r.text).toBe('from:@bo');
  });

  it('dedupes chips and keeps one date per operator', () => {
    let chips: SearchChip[] = [];
    chips = addChip(chips, { op: 'has', value: 'link' });
    chips = addChip(chips, { op: 'has', value: 'link' });
    chips = addChip(chips, { op: 'after', value: '7d', label: '7 dni temu' });
    chips = addChip(chips, { op: 'after', value: 'wczoraj', label: 'wczoraj' });
    expect(chips.map((c) => chipText(c))).toEqual([
      { prefix: 'Zawiera', value: 'link' },
      { prefix: 'Od', value: 'wczoraj' },
    ]);
  });
});

describe('chipSuggestions', () => {
  it('suggests people with avatars for from:', () => {
    const s = chipSuggestions('raport from:@b', ctx)!;
    expect(s.start).toBe(7);
    expect(s.suggestions.map((x) => x.key)).toEqual(['from:user:u-bob']);
    expect(applySuggestion('raport from:@b', s.suggestions[0]!, s)).toBe('raport ');
  });

  it('lists everyone for an empty from:, DMs for in:@', () => {
    expect(chipSuggestions('from:', ctx)!.suggestions).toHaveLength(4);
    expect(chipSuggestions('in:@', ctx)!.suggestions.map((x) => x.label)).toEqual(['Bob Nowak', 'Code Reviewer', 'Bob Nowak, Code Reviewer']);
    expect(chipSuggestions('in:@bob', ctx)!.suggestions[0]).toMatchObject({ key: 'in:c-dm-bob' });
  });

  it('suggests values for has:, is: and dates', () => {
    expect(chipSuggestions('has:', ctx)!.suggestions.map((x) => x.label)).toEqual(['has:link', 'has:plik', 'has:obraz', 'has:wzmianka', 'has:zadanie']);
    expect(chipSuggestions('is:nie', ctx)!.suggestions.map((x) => x.label)).toEqual(['is:nieprzeczytane']);
    expect(chipSuggestions('before:wcz', ctx)!.suggestions[0]).toMatchObject({ label: 'before:wczoraj', hint: 'przed wczoraj' });
  });

  it('offers operators for a word that starts one', () => {
    const s = chipSuggestions('raport fr', ctx)!;
    expect(s.suggestions[0]).toMatchObject({ type: 'operator', insert: 'from:@' });
    expect(applySuggestion('raport fr', s.suggestions[0]!, s)).toBe('raport from:@');
    expect(chipSuggestions('raport', ctx)).toBeNull();
  });
});

describe('chatSearchQuery', () => {
  it('builds the endpoint query from chips and text', () => {
    const chips: SearchChip[] = [
      { op: 'from', ref: { kind: 'user', id: 'u-bob' }, label: 'Bob', avatar: { name: 'Bob', src: null, kind: 'user' } },
      { op: 'from', ref: { kind: 'agent', id: 'a-rev' }, label: 'Rev', avatar: { name: 'Rev', src: null, kind: 'agent' } },
      { op: 'in', channelId: 'c-gen', label: '#ogólny', channelKind: 'public' },
      { op: 'has', value: 'link' },
      { op: 'on', value: '12.03.2026', label: '12 mar 2026' },
    ];
    const q = chatSearchQuery('raport "baza danych" -test from:@nikt', chips, ctx.now);
    expect(q).toEqual({
      q: 'raport "baza danych" -test',
      from: 'user:u-bob,agent:a-rev',
      in: 'c-gen',
      has: 'link',
      after: new Date(2026, 2, 12).toISOString(),
      before: new Date(2026, 2, 13).toISOString(),
    });
  });

  it('normalizes handles', () => {
    expect(normalizeHandle('Łukasz Żak')).toBe('lukaszzak');
  });
});
