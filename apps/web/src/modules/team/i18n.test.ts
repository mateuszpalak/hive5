import { afterEach, describe, expect, it, vi } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
const { HANDOFF_STATUS } = await import('./api');
const { memberLimitState, memberWindows } = await import('./limits');

// PLQ-478: the team module follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('team in English', () => {
  it('labels handoff states, windows and limit chips', () => {
    setLocalePreference('en');
    expect(HANDOFF_STATUS.pending.label).toBe('Waiting for a decision');
    expect(memberWindows({ limits: null, fiveHour: null, sevenDay: null }).map((w) => w.label)).toEqual(['Session (5 hours)', 'Week (all models)']);
    expect(memberLimitState([{ id: 'five_hour', label: '5 h', usedPercent: 100, resetsAt: null }])).toEqual({ label: 'Limit used up', tone: 'warning' });
    setLocalePreference('pl');
    expect(HANDOFF_STATUS.pending.label).toBe('Czeka na decyzję');
  });
});
