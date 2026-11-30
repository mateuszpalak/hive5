import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
const { describeCron, describeInterval, duration, RUN_STATUS } = await import('./logic');

// PLQ-478: the automations module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('automations in English', () => {
  it('describes schedules, durations and statuses', () => {
    setLocalePreference('en');
    expect(describeInterval(120)).toBe('every 2 hours');
    expect(describeInterval(1440)).toBe('daily');
    expect(describeCron('0 9 * * 1-5')).toBe('on weekdays at 09:00');
    expect(describeCron('30 8 * * 1')).toBe('every Monday at 08:30');
    expect(duration('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.500Z')).toBe('1.5 s');
    expect(RUN_STATUS.no_changes.label).toBe('No changes');
    setLocalePreference('pl');
    expect(describeInterval(120)).toBe('co 2 godziny');
    expect(describeInterval(300)).toBe('co 5 godzin');
    expect(duration('2026-01-01T00:00:00.000Z', '2026-01-01T00:00:01.500Z')).toBe('1,5 s');
  });
});
