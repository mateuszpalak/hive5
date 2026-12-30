import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ kind: 'desktop', updateMethod: 'inApp' }));

vi.mock('@/platform', () => ({
  platform: {
    get kind() {
      return h.kind;
    },
    get isNative() {
      return h.kind !== 'web';
    },
    get updateMethod() {
      return h.updateMethod;
    },
    serverUrl: () => 'https://hive.example',
    companion: { available: false },
  },
}));
vi.mock('../FirstRunPage', () => ({ FirstRunPage: () => null }));
vi.mock('../status-bar/StatusBarSettingsCard', () => ({ StatusBarSettingsCard: () => null }));
vi.mock('./GuideCompanionCard', () => ({ GuideCompanionCard: () => null }));

import { AppPanel } from './AppPanel';

afterEach(() => {
  cleanup();
  h.kind = 'desktop';
  h.updateMethod = 'inApp';
});

describe('Settings, App: updates (PLQ-500, D198)', () => {
  it('an install that updates itself has the check and the channel', () => {
    render(<AppPanel />);
    expect(screen.getByRole('button', { name: 'Sprawdź aktualizacje' })).toBeTruthy();
    expect(screen.getByLabelText('Kanał aktualizacji')).toBeTruthy();
    expect(screen.queryByText(/pacman -U/)).toBeNull();
  });

  it('a pacman install has neither, and says how it is updated', () => {
    h.updateMethod = 'pacman';
    render(<AppPanel />);
    expect(screen.queryByRole('button', { name: 'Sprawdź aktualizacje' })).toBeNull();
    expect(screen.queryByLabelText('Kanał aktualizacji')).toBeNull();
    expect(screen.getByText(/sudo pacman -U/)).toBeTruthy();
  });

  it('the browser shows nothing about app updates', () => {
    h.kind = 'web';
    render(<AppPanel />);
    expect(screen.queryByRole('button', { name: 'Sprawdź aktualizacje' })).toBeNull();
    expect(screen.queryByText(/pacman -U/)).toBeNull();
  });
});
