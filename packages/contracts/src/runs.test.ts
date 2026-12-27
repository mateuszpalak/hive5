import { describe, expect, it } from 'vitest';
import { ACTIVE_RUN_STATUSES, isRunActive, isRunTerminal, RUN_STATUSES, TERMINAL_RUN_STATUSES } from './runs.ts';

describe('run statuses', () => {
  it('counts a run waiting for a device as active', () => {
    expect(ACTIVE_RUN_STATUSES).toEqual(['queued', 'running', 'blocked', 'waiting_for_runner']);
    expect(isRunActive('waiting_for_runner')).toBe(true);
  });

  it('counts succeeded, failed and cancelled as terminal', () => {
    expect(TERMINAL_RUN_STATUSES).toEqual(['succeeded', 'failed', 'cancelled']);
  });

  it('puts every status in exactly one of the two sets', () => {
    expect([...ACTIVE_RUN_STATUSES, ...TERMINAL_RUN_STATUSES]).toEqual(RUN_STATUSES);
    for (const status of RUN_STATUSES) expect(isRunActive(status)).toBe(!isRunTerminal(status));
  });
});
