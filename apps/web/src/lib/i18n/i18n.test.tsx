import { afterEach, describe, expect, it } from 'vitest';
import { isValidElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  defineMessages,
  formatDate,
  formatNumber,
  formatTime,
  getLocale,
  lazyRecord,
  registeredCatalogs,
  resolveLocale,
  setLocalePreference,
  storedLocalePreference,
  subscribeLocale,
  systemLocale,
  type Catalog,
  type Message,
} from './index';

// every catalog of the app: `messages.ts` / `*.messages.ts` anywhere under src (modules included)
import.meta.glob(['../../**/messages.ts', '../../**/*.messages.ts'], { eager: true });

const placeholders = (m: Message | undefined): string[] => {
  const forms = typeof m === 'string' ? [m] : m ? Object.values(m) : [];
  return [...new Set(forms.flatMap((f) => [...f.matchAll(/\{(\w+)\}/g)].map((x) => x[1]!)))].filter((p) => p !== 'count').sort();
};

afterEach(() => setLocalePreference('pl'));

describe('catalogs (PLQ-478)', () => {
  const catalogs = [...registeredCatalogs()];

  it('finds the shell catalogs', () => {
    const names = catalogs.map(([ns]) => ns);
    for (const ns of ['ui', 'lib', 'platform', 'shell', 'settings', 'project', 'profile', 'support', 'statusBar', 'notice']) expect(names).toContain(ns);
  });

  it.each(catalogs)('%s: every key has both languages, matching placeholders and plural forms', (_ns, { en, pl }) => {
    expect(Object.keys(pl).sort()).toEqual(Object.keys(en).sort());
    for (const key of Object.keys(en)) {
      const e = en[key]!;
      const p = (pl as Catalog)[key]!;
      expect(placeholders(p), key).toEqual(placeholders(e));
      if (typeof e === 'string') {
        expect(typeof p, key).toBe('string');
        expect(e.trim(), key).not.toBe('');
        expect((p as string).trim(), key).not.toBe('');
      } else {
        expect(Object.keys(e).sort(), key).toEqual(['one', 'other']);
        expect(typeof p === 'object' && Object.keys(p).sort(), key).toEqual(['few', 'many', 'one', 'other']);
      }
    }
  });

  it.each(catalogs)('%s: no em dash (PLQ-475)', (_ns, { en, pl }) => {
    for (const [key, m] of [...Object.entries(en), ...Object.entries(pl)]) expect(JSON.stringify(m), key).not.toContain('\u2014');
  });
});

describe('defineMessages', () => {
  const m = defineMessages(
    'test.i18n',
    { hello: 'Hello, {name}!', files: { one: '{count} file', other: '{count} files' }, plain: 'Plain' },
    { hello: 'Cześć, {name}!', files: { one: '{count} plik', few: '{count} pliki', many: '{count} plików', other: '{count} pliku' }, plain: 'Zwykły' },
  );

  it('translates with the active language and interpolates', () => {
    setLocalePreference('en');
    expect(m.t('hello', { name: 'Ala' })).toBe('Hello, Ala!');
    expect(m.t('plain')).toBe('Plain');
    setLocalePreference('pl');
    expect(m.t('hello', { name: 'Ala' })).toBe('Cześć, Ala!');
  });

  it('picks Polish plural forms (1 plik, 2 pliki, 5 plików, 22 pliki, 12 plików)', () => {
    setLocalePreference('pl');
    expect([1, 2, 5, 22, 12, 1.5].map((count) => m.t('files', { count }))).toEqual(['1 plik', '2 pliki', '5 plików', '22 pliki', '12 plików', '1,5 pliku']);
    setLocalePreference('en');
    expect([1, 2, 1000].map((count) => m.t('files', { count }))).toEqual(['1 file', '2 files', '1,000 files']);
  });

  it('rich() puts React nodes into placeholders', () => {
    setLocalePreference('en');
    const node = m.rich('hello', { name: <strong>Ala</strong> });
    expect(isValidElement(node)).toBe(true);
    expect(renderToStaticMarkup(<>{node}</>)).toBe('Hello, <strong>Ala</strong>!');
  });

  it('is typed: unknown keys and missing params do not compile', () => {
    // @ts-expect-error unknown key
    expect(m.t('nope')).toBe('nope');
    // @ts-expect-error missing {name}
    expect(m.t('hello')).toContain('{name}');
  });

  it('lazyRecord reads the label when indexed', () => {
    const labels = lazyRecord(['plain'] as const, (k) => m.t(k));
    setLocalePreference('en');
    expect(labels.plain).toBe('Plain');
    setLocalePreference('pl');
    expect(labels.plain).toBe('Zwykły');
  });
});

describe('locale', () => {
  it('English is the default; System follows the browser languages', () => {
    expect(resolveLocale(undefined)).toBe('en');
    expect(resolveLocale(null)).toBe('en');
    expect(systemLocale(['pl-PL', 'en-US'])).toBe('pl');
    expect(systemLocale(['de-DE', 'en-GB'])).toBe('en');
    expect(systemLocale(['de-DE'])).toBe('en');
    expect(systemLocale([])).toBe('en');
  });

  it('applies a preference at once, remembers it on the device and notifies listeners', () => {
    let calls = 0;
    const off = subscribeLocale(() => calls++);
    setLocalePreference('en');
    expect(getLocale()).toBe('en');
    expect(document.documentElement.lang).toBe('en');
    expect(storedLocalePreference()).toBe('en');
    setLocalePreference('en');
    setLocalePreference('pl');
    off();
    expect(calls).toBe(2);
  });

  it('formats dates and numbers with the active language', () => {
    const d = new Date(2026, 2, 3, 14, 5);
    setLocalePreference('pl');
    expect(formatDate(d)).toBe('3.03.2026');
    expect(formatTime(d)).toBe('14:05');
    expect(formatNumber(1234.5)).toBe('1234,5');
    setLocalePreference('en');
    expect(formatDate(d)).toBe('3/3/2026');
    expect(formatTime(d)).toBe('02:05 PM');
    expect(formatNumber(1234.5)).toBe('1,234.5');
    expect(formatDate('not a date')).toBe('');
  });
});
