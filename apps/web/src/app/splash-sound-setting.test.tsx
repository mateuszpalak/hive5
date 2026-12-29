import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const env = vi.hoisted(() => ({ kind: 'desktop' as 'desktop' | 'web' }));

vi.mock('@/platform', () => ({
  platform: {
    get kind() {
      return env.kind;
    },
  },
}));
vi.mock('./session', () => ({ useSession: () => ({ settings: {}, updateSettings: vi.fn(async () => {}) }) }));

import { NotificationSoundCard } from './NotificationsSettings';

afterEach(() => {
  cleanup();
  env.kind = 'desktop';
  localStorage.removeItem('hive.splash.sound');
});

describe('welcome screen sound in Settings → Notifications (PLQ-598)', () => {
  it('sits in the sounds card on the desktop app and stays a per-device preference', () => {
    render(<NotificationSoundCard />);
    expect(screen.getByText('Dźwięk ekranu powitalnego')).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Dźwięk ekranu powitalnego: wyłącz' }));
    expect(localStorage.getItem('hive.splash.sound')).toBe('off');
    expect(screen.getByRole('switch', { name: 'Dźwięk ekranu powitalnego: włącz' }).getAttribute('aria-checked')).toBe('false');
  });

  it('PLQ-945: no sound switch wraps under its text', () => {
    render(<NotificationSoundCard />);
    const rows = [...document.querySelectorAll('[data-setting-row]')];
    expect(rows).toHaveLength(9);
    for (const row of rows) expect(row.firstElementChild!.className).not.toContain('flex-wrap');
    for (const toggle of screen.getAllByRole('switch')) expect(toggle.className).toContain('pointer-coarse:before:-inset-y-3');
  });

  it('is not shown in the browser, which has no welcome screen', () => {
    env.kind = 'web';
    render(<NotificationSoundCard />);
    expect(screen.queryByText('Dźwięk ekranu powitalnego')).toBeNull();
  });
});
