import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { celebrate, CELEBRATION_COOLDOWN_MS, resetCelebrations } from './celebrate';

const clear = () => document.querySelectorAll('[data-celebrate]').forEach((n) => n.remove());

describe('celebrate triggers', () => {
  let now = 1_000_000;
  beforeEach(() => {
    resetCelebrations();
    vi.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    clear();
  });

  it('needs a moment: a bare call (a click, a vote) never flies the bee', () => {
    expect(celebrate()).toBe(false);
    expect(document.querySelector('[data-celebrate]')).toBeNull();
  });

  it('keeps a cooldown per kind, so one moment never silences another', () => {
    expect(celebrate({ kind: 'gate-opened' })).toBe(true);
    clear();
    now += 1_000;
    expect(celebrate({ kind: 'gate-opened' })).toBe(false);
    expect(celebrate({ kind: 'run-succeeded' })).toBe(true);
    clear();
    expect(celebrate({ kind: 'task-column-cleared' })).toBe(true);
    clear();
    now += CELEBRATION_COOLDOWN_MS['gate-opened'];
    expect(celebrate({ kind: 'gate-opened' })).toBe(true);
  });

  it('flies one bee at a time', () => {
    expect(celebrate({ kind: 'gate-opened' })).toBe(true);
    expect(celebrate({ kind: 'run-succeeded' })).toBe(false);
    expect(document.querySelectorAll('[data-celebrate]').length).toBe(1);
  });
});
