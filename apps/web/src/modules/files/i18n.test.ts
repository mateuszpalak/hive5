import { afterEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { formatBytes, placeLabel, postedLabel } from './format';
import { FILE_TABS } from './Sidebar';

// PLQ-478: the files module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('files in English', () => {
  it('labels tabs, places and dates', () => {
    setLocalePreference('en');
    expect(FILE_TABS.map((t) => t.label)).toEqual(['All', 'Images', 'Documents', 'Media', 'Other']);
    expect(placeLabel({ channel: { id: 'c', name: 'x', kind: 'dm' } } as never)).toBe('direct message');
    expect(postedLabel('2026-11-26T08:00:00Z', new Date('2026-11-26T12:00:00Z'))).toMatch(/^today, /);
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
  });
});
