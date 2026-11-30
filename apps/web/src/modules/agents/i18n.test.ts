import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
const { duration, formatTotals, PERMISSIONS, relativeTime, RUN_STATUS, RUN_TRIGGER_LABEL } = await import('./format');
const { groupSummary } = await import('./activity');
const { FILE_CHANGE_LABELS, filesLabel } = await import('./review/diff-rows');

// PLQ-478: the agents module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

const NOW = Date.parse('2026-11-30T12:00:00Z');
const row = { object: 'src/a.ts' } as never;

describe('agents in English', () => {
  it('formats times, statuses and usage', () => {
    setLocalePreference('en');
    expect(relativeTime('2026-11-30T11:58:00Z', NOW)).toBe('2 min ago');
    expect(duration('2026-11-30T10:00:00Z', '2026-11-30T11:05:00Z')).toBe('1 h 5 min');
    expect(RUN_STATUS.blocked.label).toBe('Waiting for a decision');
    expect(PERMISSIONS.read_only).toEqual({ label: 'Read only', description: 'Reads and analyses, changes nothing.' });
    expect(RUN_TRIGGER_LABEL.agent).toBe('Another agent');
    expect(formatTotals({ turns: 1, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.5, costPartial: false })).toBe('1 turn · 15 tokens · $0.50');
    setLocalePreference('pl');
    expect(RUN_STATUS.blocked.label).toBe('Czeka na decyzję');
    expect(PERMISSIONS.read_only.label).toBe('Tylko odczyt');
  });

  it('folds activity and counts files in both languages', () => {
    setLocalePreference('en');
    expect(groupSummary('read', [row, row, row])).toBe('Read 3 files');
    expect(groupSummary('search', [row, row])).toBe('Searched 2 times');
    expect(filesLabel(1)).toBe('1 file');
    expect(FILE_CHANGE_LABELS.renamed).toBe('moved');
    setLocalePreference('pl');
    expect(groupSummary('read', [row, row, row])).toBe('Przeczytał 3 pliki');
    expect([1, 3, 5, 22].map(filesLabel)).toEqual(['1 plik', '3 pliki', '5 plików', '22 pliki']);
  });
});
