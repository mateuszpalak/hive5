import { afterEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { formatBytes, skippedSummary } from './code';
import { TYPE_LABEL } from './labels';

// PLQ-478: the knowledge module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('knowledge in English', () => {
  it('labels document types, sizes and skipped files', () => {
    setLocalePreference('en');
    expect(TYPE_LABEL.adr).toBe('Technical decision (ADR)');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1.5 MB');
    expect(skippedSummary({ binary: 2, size: 1 })).toBe('Skipped 3 files: 2 binary, 1 too large');
    setLocalePreference('pl');
    expect(TYPE_LABEL.adr).toBe('Decyzja techniczna (ADR)');
    expect(formatBytes(1.5 * 1024 * 1024)).toBe('1,5 MB');
    expect(skippedSummary({ binary: 2, size: 1 })).toBe('Pominięto 3 pliki: 2 binarne, 1 za duże');
  });
});
