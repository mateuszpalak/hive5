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
const session = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }));
vi.mock('./session', () => ({ useSession: () => ({ settings: session.settings, updateSettings: vi.fn(async () => {}) }) }));

import { NotificationSoundCard } from './NotificationsSettings';

afterEach(() => {
  cleanup();
  env.kind = 'desktop';
  session.settings = {};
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
    fireEvent.click(screen.getByRole('button', { name: /Dostosuj dźwięki/ }));
    const rows = [...document.querySelectorAll('[data-setting-row]')];
    expect(rows).toHaveLength(9);
    for (const row of rows) expect(row.firstElementChild!.className).not.toContain('flex-wrap');
    for (const toggle of screen.getAllByRole('switch')) expect(toggle.className).toContain('pointer-coarse:before:-inset-y-3');
  });

  it('keeps the single sounds folded, with the volume in sight, and names what differs from the default (PLQ-948)', () => {
    const { unmount } = render(<NotificationSoundCard />);
    const fold = screen.getByRole('button', { name: /Dostosuj dźwięki/ });
    expect(fold.getAttribute('aria-expanded')).toBe('false');
    expect(fold.textContent).toContain('Jak domyślnie');
    expect(screen.getByRole('slider', { name: 'Głośność' })).toBeTruthy();
    expect(screen.queryByRole('switch', { name: /Wzmianka/ })).toBeNull();
    unmount();
    session.settings = { notificationSound: { mentions: false, sent: true } };
    render(<NotificationSoundCard />);
    expect(screen.getByRole('button', { name: /Dostosuj dźwięki/ }).textContent).toMatch(/wyłączone: Wzmianki.* · włączone: /);
  });

  it('is not shown in the browser, which has no welcome screen', () => {
    env.kind = 'web';
    render(<NotificationSoundCard />);
    expect(screen.queryByText('Dźwięk ekranu powitalnego')).toBeNull();
  });
});
