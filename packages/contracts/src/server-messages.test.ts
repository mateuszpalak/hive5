import { describe, expect, it } from 'vitest';
import {
  isServerMessageKey,
  parseServerLocale,
  renderLocalizable,
  renderServerMessage,
  SERVER_MESSAGES_EN,
  SERVER_MESSAGES_PL,
  serverLocaleOf,
  sm,
  systemMessageI18n,
  type ServerMessageTemplate,
} from './server-messages.ts';

const placeholders = (m: ServerMessageTemplate): string[] => [...new Set([...JSON.stringify(m).matchAll(/\{(\w+)\}/g)].map((x) => x[1]!))].sort();

describe('server messages (PLQ-485, D42)', () => {
  it('Polish has every English key with the same placeholders and the Polish plural forms, no em dash', () => {
    const en = SERVER_MESSAGES_EN as Record<string, ServerMessageTemplate>;
    const pl = SERVER_MESSAGES_PL as Record<string, ServerMessageTemplate>;
    expect(Object.keys(pl).sort()).toEqual(Object.keys(en).sort());
    for (const [key, e] of Object.entries(en)) {
      const p = pl[key]!;
      expect(placeholders(p), key).toEqual(placeholders(e));
      if (typeof e === 'string') expect(typeof p, key).toBe('string');
      else expect(Object.keys(p).sort(), key).toEqual(['few', 'many', 'one', 'other']);
      expect(JSON.stringify([e, p]), key).not.toContain(String.fromCharCode(0x2014));
    }
  });

  it('resolves the language like the agents do: pl is Polish, everything else English', () => {
    expect(serverLocaleOf({ locale: 'pl' })).toBe('pl');
    expect(serverLocaleOf({ locale: 'en' })).toBe('en');
    expect(serverLocaleOf({ locale: 'system' })).toBe('en');
    expect(serverLocaleOf({})).toBe('en');
    expect(serverLocaleOf(null)).toBe('en');
  });

  it('renders a key with params in English and Polish', () => {
    const msg = sm('channelAlreadyExists', { name: 'ops' });
    expect(msg).toEqual({ key: 'channelAlreadyExists', params: { name: 'ops' } });
    expect(renderServerMessage('en', msg)).toBe('Channel #ops already exists');
    expect(renderServerMessage('pl', msg)).toBe('Kanał #ops już istnieje');
    expect(renderServerMessage('en', sm('taskNotFound'))).toBe('Task not found');
    expect(renderServerMessage('pl', sm('taskNotFound'))).toBe('Nie znaleziono zadania');
    expect(renderLocalizable('pl', 'user text stays')).toBe('user text stays');
  });

  it('picks plural forms', () => {
    const ttl = (count: number, locale: 'en' | 'pl') => renderServerMessage(locale, sm('notice.channelArchivedTtl', { count }));
    expect(ttl(1, 'en')).toContain('after 1 day without');
    expect(ttl(7, 'en')).toContain('after 7 days without');
    expect(ttl(1, 'pl')).toContain('po 1 dniu bez');
    expect(ttl(7, 'pl')).toContain('po 7 dniach bez');
    expect(renderServerMessage('pl', sm('notify.chainSteps', { count: 3 }))).toBe('Agenty rozmawiają ze sobą od 3 kroków');
  });

  it('seeded names: English by default, Polish for a Polish person', () => {
    expect(renderServerMessage('en', sm('seed.defaultBoardName'))).toBe('Main');
    expect(renderServerMessage('pl', sm('seed.defaultBoardName'))).toBe('Główna');
  });

  it('names a catalog kind param in the reader language and renders card titles (PLQ-490)', () => {
    const msg = sm('resolveNotFoundBy', { itemKind: 'skill', slug: 'review', byKind: 'channel-template', bySlug: 'incident' });
    expect(renderServerMessage('en', msg)).toBe('Not found in the catalog: skill "review" (required by channel template "incident")');
    expect(renderServerMessage('pl', msg)).toBe('Nie ma w katalogu: skill „review” (wymaga tego: szablon kanału „incident”)');
    // only `…Kind` params with a known kind are translated
    expect(renderServerMessage('pl', sm('catalogItemNotFound', { itemKind: 'gadget', slug: 'x' }))).toBe('Nie znaleziono elementu: gadget „x”');
    expect(renderServerMessage('pl', sm('card.chainBrake', { count: 6 }))).toBe('Agenty rozmawiają ze sobą od 6 kroków. Kontynuować?');
    expect(renderServerMessage('en', sm('card.chainBrake', { count: 1 }))).toBe('Agents have been talking to each other for 1 step. Continue?');
    expect(renderServerMessage('pl', sm('activity.outcome.errors', { count: 2 }))).toBe('2 błędy');
  });

  it('accepts only the languages the server writes from a client header', () => {
    expect(parseServerLocale('pl')).toBe('pl');
    expect(parseServerLocale(['en'])).toBe('en');
    expect(parseServerLocale('pl-PL')).toBeNull();
    expect(parseServerLocale(undefined)).toBeNull();
  });

  it('reads metadata.i18n of a stored system message and ignores anything else', () => {
    expect(systemMessageI18n({ i18n: { key: 'notice.channelRestored', params: { name: 'Ala' } } })).toEqual({ key: 'notice.channelRestored', params: { name: 'Ala' } });
    expect(systemMessageI18n({ i18n: { key: 'no.such.key' } })).toBeNull();
    expect(systemMessageI18n({ kind: 'task_created' })).toBeNull();
    expect(systemMessageI18n(null)).toBeNull();
    // one reader's own version (metadata.i18nFor) wins for that reader only
    const both = { i18n: { key: 'notice.handoffRequest', params: { title: 'T', url: '/u' } }, i18nFor: { u1: { key: 'notice.handoffSent', params: { title: 'T', url: '/u' } } } };
    expect(systemMessageI18n(both, 'u1')?.key).toBe('notice.handoffSent');
    expect(systemMessageI18n(both, 'u2')?.key).toBe('notice.handoffRequest');
    expect(systemMessageI18n(both)?.key).toBe('notice.handoffRequest');
    expect(systemMessageI18n({ ...both, i18nFor: { u1: { key: 'no.such.key' } } }, 'u1')?.key).toBe('notice.handoffRequest');
    expect(isServerMessageKey('toString')).toBe(false);
  });
});
