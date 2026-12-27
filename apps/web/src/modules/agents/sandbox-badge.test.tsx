import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import { NoSandboxBadge } from './SandboxBadge';

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('the "No sandbox" chip of a past server run (PLQ-556, D146)', () => {
  it('is a warning chip with a hint for screen readers, in English and Polish', () => {
    setLocalePreference('en');
    render(<NoSandboxBadge />);
    const chip = screen.getByText('No sandbox');
    expect(chip.getAttribute('data-tone')).toBe('warning');
    expect(chip.getAttribute('title')).toMatch(/without an OS sandbox/);
    cleanup();

    setLocalePreference('pl');
    render(<NoSandboxBadge />);
    expect(screen.getByText('Bez sandboxa').getAttribute('title')).toMatch(/serwerze Hive5 bez sandboxa/);
  });

  it('says something else for a run on a device', () => {
    setLocalePreference('en');
    render(<NoSandboxBadge device />);
    expect(screen.getByText('No sandbox').getAttribute('title')).toMatch(/on the device/);
  });
});
