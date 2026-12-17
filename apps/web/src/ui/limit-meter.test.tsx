import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { currentUsedPercent, formatRenewsIn, limitLevel, remainingPercent } from './limit-meter';
import { LimitMeter } from './LimitMeter';

afterEach(cleanup);

const NOW = Date.parse('2026-11-26T10:00:00Z');
const at = (ms: number) => new Date(NOW + ms).toISOString();
const MIN = 60_000;
const HOUR = 60 * MIN;

describe('remainingPercent', () => {
  it('inverts and clamps the used share', () => {
    expect(remainingPercent(38)).toBe(62);
    expect(remainingPercent(37.6)).toBe(62);
    expect(remainingPercent(120)).toBe(0);
    expect(remainingPercent(-5)).toBe(100);
    expect(remainingPercent(null)).toBeNull();
    expect(remainingPercent(undefined)).toBeNull();
    expect(remainingPercent(Number.NaN)).toBeNull();
  });
});

describe('currentUsedPercent', () => {
  it('treats a window whose reset time has passed as unused', () => {
    expect(currentUsedPercent(80, at(-MIN), NOW)).toBe(0);
    expect(currentUsedPercent(80, at(HOUR), NOW)).toBe(80);
    expect(currentUsedPercent(80, null, NOW)).toBe(80);
    expect(currentUsedPercent(null, at(-MIN), NOW)).toBeNull();
  });

  it('shows a reset window as unused in the meter', () => {
    render(<LimitMeter label="Session" usedPercent={90} resetsAt={at(-HOUR)} now={NOW} />);
    expect(screen.getByRole('progressbar', { name: 'Session' }).getAttribute('aria-valuenow')).toBe('0');
  });
});

describe('limitLevel thresholds (remaining)', () => {
  it.each([
    [100, 'plenty'],
    [51, 'plenty'],
    [50, 'low'],
    [35, 'low'],
    [20, 'low'],
    [19, 'critical'],
    [8, 'critical'],
    [0, 'critical'],
    [null, 'unknown'],
  ] as const)('%s%% → %s', (remaining, level) => {
    expect(limitLevel(remaining)).toBe(level);
  });
});

describe('formatRenewsIn', () => {
  it('speaks in minutes, hours and days', () => {
    expect(formatRenewsIn(null, NOW)).toBe('');
    expect(formatRenewsIn('nope', NOW)).toBe('');
    expect(formatRenewsIn(at(-MIN), NOW)).toBe('już się odnowił');
    expect(formatRenewsIn(at(20_000), NOW)).toBe('odnowi się za chwilę');
    expect(formatRenewsIn(at(25 * MIN), NOW)).toBe('odnowi się za 25 min');
    expect(formatRenewsIn(at(3 * HOUR), NOW)).toBe('odnowi się za 3 h');
    expect(formatRenewsIn(at(3 * HOUR + 15 * MIN), NOW)).toBe('odnowi się za 3 h 15 min');
    expect(formatRenewsIn(at(3 * HOUR + 59 * MIN + 50_000), NOW)).toBe('odnowi się za 4 h');
    expect(formatRenewsIn(at(26 * HOUR), NOW)).toBe('odnowi się za 1 dzień 2 h');
    expect(formatRenewsIn(at(72 * HOUR), NOW)).toBe('odnowi się za 3 dni');
  });
});

describe('LimitMeter', () => {
  it('shows the used share as an accessible progress bar', () => {
    render(<LimitMeter label="Sesja (5 godzin)" usedPercent={92.4} resetsAt={at(2 * HOUR)} now={NOW} />);
    const bar = screen.getByRole('progressbar', { name: 'Sesja (5 godzin)' });
    expect(bar.getAttribute('aria-valuenow')).toBe('92');
    expect(bar.getAttribute('aria-valuetext')).toContain('Wykorzystano 92%');
    expect(bar.getAttribute('aria-valuetext')).toContain('odnowi się za 2 h');
    expect(screen.getByText('Wykorzystano 92%')).toBeTruthy();
    expect(screen.getByText('Prawie wyczerpany')).toBeTruthy();
    expect(bar.closest('[data-limit-level]')?.getAttribute('data-limit-level')).toBe('critical');
  });

  it('handles an unknown reading without a value', () => {
    render(<LimitMeter label="Tydzień" usedPercent={null} resetsAt={null} now={NOW} />);
    const bar = screen.getByRole('progressbar', { name: 'Tydzień' });
    expect(bar.hasAttribute('aria-valuenow')).toBe(false);
    expect(screen.getByText('Nieznane')).toBeTruthy();
    expect(screen.queryByText(/0%/)).toBeNull();
    expect(bar.getAttribute('aria-valuetext')).toBe('Limit nieznany');
  });
});
