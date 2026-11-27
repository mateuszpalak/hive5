import { describe, expect, it } from 'vitest';
import { activeMentionQuery, filterCandidates, fromMarkup, insertMention, markupToMarkdownLinks, stripMarkup, toMarkup, type MentionCandidate } from './mentions';

const U = '11111111-1111-4111-8111-111111111111';
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('mention markup', () => {
  it('round-trips between editable text and markup', () => {
    const body = `Hej @[Ala Kowalska](user:${U}), zapytaj @[Code Reviewer](agent:${A})`;
    const { text, mentions } = fromMarkup(body);
    expect(text).toBe('Hej @Ala Kowalska, zapytaj @Code Reviewer');
    expect(mentions).toEqual([
      { kind: 'user', id: U, name: 'Ala Kowalska' },
      { kind: 'agent', id: A, name: 'Code Reviewer' },
    ]);
    expect(toMarkup(text, mentions)).toBe(body);
  });

  it('prefers the longest name and requires a word boundary', () => {
    const picked = [
      { kind: 'user' as const, id: U, name: 'Ala' },
      { kind: 'user' as const, id: A, name: 'Ala Kowalska' },
    ];
    expect(toMarkup('@Ala Kowalska i @Ala oraz @Alania', picked)).toBe(`@[Ala Kowalska](user:${A}) i @[Ala](user:${U}) oraz @Alania`);
  });

  it('converts markup for display', () => {
    expect(stripMarkup(`cc @[Ala](user:${U})`)).toBe('cc @Ala');
    expect(markupToMarkdownLinks(`cc @[Ala](user:${U})`)).toBe(`cc [@Ala](mention:user:${U})`);
  });
});

describe('autocomplete', () => {
  it('detects the active @query', () => {
    expect(activeMentionQuery('hej @al', 7)).toEqual({ query: 'al', start: 4 });
    expect(activeMentionQuery('@', 1)).toEqual({ query: '', start: 0 });
    expect(activeMentionQuery('mail ala@ex', 11)).toBeNull();
    expect(activeMentionQuery('hej @al ma', 10)).toBeNull();
  });

  it('inserts the picked name', () => {
    expect(insertMention('hej @al dzięki', 7, { name: 'Ala Kowalska' })).toEqual({ text: 'hej @Ala Kowalska dzięki', caret: 18 });
  });

  it('ranks candidates (accent-insensitive)', () => {
    const all: MentionCandidate[] = [
      { kind: 'user', id: '1', name: 'Łukasz Nowak', hint: 'lukasz@x.example', avatar: null },
      { kind: 'user', id: '2', name: 'Anna Łuk', hint: 'anna@x.example', avatar: null },
      { kind: 'agent', id: '3', name: 'Code Reviewer', hint: 'reviewer', avatar: null },
    ];
    expect(filterCandidates(all, 'luk').map((c) => c.id)).toEqual(['1', '2']);
    expect(filterCandidates(all, 'rev').map((c) => c.id)).toEqual(['3']);
    expect(filterCandidates(all, '').map((c) => c.id)).toEqual(['2', '1', '3']); // people first, by name
  });
});

describe('remote A2A agents in mentions', () => {
  it('inserts a remote agent as its plain @slug handle and groups people → agents → remote agents', () => {
    expect(insertMention('zapytaj @tl', 11, { name: 'Tłumacz', kind: 'remote', hint: 'tlumacz' })).toEqual({ text: 'zapytaj @tlumacz ', caret: 17 });
    const all: MentionCandidate[] = [
      { kind: 'user', id: 'u1', name: 'Tomek', hint: 'tomek@example.com', avatar: null },
      { kind: 'remote', id: 'r1', name: 'Tłumacz', hint: 'tlumacz', avatar: null },
      { kind: 'agent', id: 'a1', name: 'Tester', hint: 'tester', avatar: null },
    ];
    expect(filterCandidates(all, 't').map((c) => c.id)).toEqual(['u1', 'a1', 'r1']);
  });

  it('keeps people visible on an empty query even with many agents', () => {
    const agents: MentionCandidate[] = Array.from({ length: 10 }, (_, i) => ({ kind: 'agent', id: `a${i}`, name: `Agent ${i}`, hint: `a${i}`, avatar: null }));
    const people: MentionCandidate[] = [
      { kind: 'user', id: 'u1', name: 'Ola', hint: 'ola@x.example', avatar: null },
      { kind: 'user', id: 'u2', name: 'Bartek', hint: 'bartek@x.example', avatar: null },
    ];
    const got = filterCandidates([...agents, ...people], '');
    expect(got).toHaveLength(8);
    expect(got.slice(0, 2).map((c) => c.id)).toEqual(['u2', 'u1']);
    expect(got.slice(2).every((c) => c.kind === 'agent')).toBe(true);
  });
});
