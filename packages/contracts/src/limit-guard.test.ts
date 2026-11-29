import { describe, expect, it } from 'vitest';
import { LIMIT_PAUSE_PERCENT, limitPauseWindow } from './limit-guard.ts';
import { exhaustedLimitWindow } from './payer.ts';

const NOW = new Date('2026-11-29T10:00:00Z');
const LATER = '2026-11-29T14:00:00Z';
const w = (id: string, usedPercent: number | null, resetsAt: string | null = LATER) => ({ id, label: id, usedPercent, resetsAt });

describe('unknown limits are not zero and never trigger a brake', () => {
  it('does not pause at 95 % when the usage is unknown', () => {
    expect(limitPauseWindow({ windows: [w('five_hour', null), w('seven_day', null)] }, LIMIT_PAUSE_PERCENT, NOW)).toBeNull();
    expect(limitPauseWindow({ windows: [] }, LIMIT_PAUSE_PERCENT, NOW)).toBeNull();
    expect(limitPauseWindow(null, LIMIT_PAUSE_PERCENT, NOW)).toBeNull();
    expect(limitPauseWindow(undefined, LIMIT_PAUSE_PERCENT, NOW)).toBeNull();
  });

  it('pauses on the known window when the other one is unknown', () => {
    expect(limitPauseWindow({ windows: [w('five_hour', null), w('seven_day', 97)] }, LIMIT_PAUSE_PERCENT, NOW)).toMatchObject({ id: 'seven_day', usedPercent: 97 });
  });

  it('does not treat an unknown window as exhausted', () => {
    expect(exhaustedLimitWindow({ windows: [w('five_hour', null), w('seven_day', null)] }, NOW)).toBeNull();
    expect(exhaustedLimitWindow(null, NOW)).toBeNull();
    expect(exhaustedLimitWindow({ windows: [w('five_hour', 100)] }, NOW)).toMatchObject({ id: 'five_hour' });
  });
});
