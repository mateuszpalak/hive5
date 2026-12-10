import { afterEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { KIND_META, pluralElements, TEMPLATE_TYPE_LABEL } from './lib';

afterEach(() => setLocalePreference('pl'));

describe('marketplace in English', () => {
  it('labels kinds, template types and item counts', () => {
    setLocalePreference('en');
    expect(KIND_META.app.plural).toBe('Apps');
    expect(TEMPLATE_TYPE_LABEL.feature).toBe('New feature');
    expect([1, 3].map(pluralElements)).toEqual(['1 item', '3 items']);
    setLocalePreference('pl');
    expect(KIND_META.app.plural).toBe('Aplikacje');
    expect(TEMPLATE_TYPE_LABEL.feature).toBe('Nowa funkcja');
  });
});
