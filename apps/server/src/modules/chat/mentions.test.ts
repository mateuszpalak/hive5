import { describe, expect, it } from 'vitest';
import { prefixTsQuery } from './service.ts';
import { findPlainHandles, mentionMarkup, parseMentions, previewText, resolvePlainMentions, stripMentionMarkup } from './mentions.ts';

const U1 = '11111111-1111-4111-8111-111111111111';
const A1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

describe('mentions', () => {
  it('parses unique mentions in order', () => {
    const body = `Hej ${mentionMarkup('user', U1, 'Ala Kowalska')} i ${mentionMarkup('agent', A1, 'Code Reviewer')}, ${mentionMarkup('user', U1, 'Ala')}`;
    expect(parseMentions(body)).toEqual([
      { kind: 'user', id: U1 },
      { kind: 'agent', id: A1 },
    ]);
  });

  it('sanitizes names in markup', () => {
    expect(mentionMarkup('user', U1, 'A[l]a\nB')).toBe(`@[A l a B](user:${U1})`);
  });

  it('strips markup to @Name', () => {
    expect(stripMentionMarkup(`cc ${mentionMarkup('agent', A1, 'Reviewer')}!`)).toBe('cc @Reviewer!');
  });

  it('finds plain handles but not e-mails, markup or code', () => {
    const body = `@code-reviewer zobacz, napisz do ala@example.com, ${mentionMarkup('user', U1, 'Ala')} \`@nie\` @qa.`;
    expect(findPlainHandles(body)).toEqual(['code-reviewer', 'qa']);
  });

  it('resolves plain handles from a directory, outside code', () => {
    const dir = new Map([['reviewer', { kind: 'agent' as const, id: A1, name: 'Code Reviewer' }]]);
    const out = resolvePlainMentions('@reviewer sprawdź `@reviewer` i @nieznany', dir);
    expect(out).toBe(`@[Code Reviewer](agent:${A1}) sprawdź \`@reviewer\` i @nieznany`);
    expect(parseMentions(out)).toEqual([{ kind: 'agent', id: A1 }]);
  });

  it('builds short previews', () => {
    expect(previewText(`**Ważne** ${mentionMarkup('user', U1, 'Ala')}\n\n\`\`\`ts\nconst x = 1\n\`\`\` koniec`)).toBe('Ważne @Ala [kod] koniec');
    expect(previewText('x'.repeat(200), 10)).toHaveLength(10);
  });
});

describe('prefixTsQuery', () => {
  it('builds prefix queries for plain input only', () => {
    expect(prefixTsQuery('wdroż plan!')).toBe('wdroż:* & plan:*');
    expect(prefixTsQuery('"dokładnie to"')).toBeNull();
    expect(prefixTsQuery('plan -test')).toBeNull();
    expect(prefixTsQuery('a OR b')).toBeNull();
    expect(prefixTsQuery("'&|!")).toBeNull();
  });
});
