import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
const { formatSize, pluralConflicts, timeAgo } = await import('./format');

// PLQ-478: the channel document follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('canvas in English', () => {
  it('counts conflicts, sizes and times', () => {
    setLocalePreference('en');
    expect([1, 2, 5].map(pluralConflicts)).toEqual(['1 conflict', '2 conflicts', '5 conflicts']);
    expect(formatSize(1536)).toBe('1.5 KB');
    expect(timeAgo(new Date(Date.now() - 1000).toISOString())).toBe('just now');
    setLocalePreference('pl');
    expect([1, 2, 5].map(pluralConflicts)).toEqual(['1 konflikt', '2 konflikty', '5 konfliktów']);
    expect(formatSize(1536)).toBe('1,5 KB');
  });
});
