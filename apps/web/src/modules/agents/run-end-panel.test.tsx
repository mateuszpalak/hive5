import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { UserSettings } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

let settings: UserSettings = {};
const updateSettings = vi.fn(async (patch: Partial<UserSettings>) => {
  settings = { ...settings, ...patch };
});
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ settings, updateSettings }),
}));

const { RunEndPanel } = await import('./RunEndPanel');

afterEach(() => {
  cleanup();
  updateSettings.mockClear();
  settings = {};
});

describe('RunEndPanel', () => {
  it('defaults to "End by itself" and 24 hours; choices are saved as runEnd', () => {
    setLocalePreference('en');
    render(<RunEndPanel />);
    expect(screen.getByRole('radio', { name: /End by itself/ }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Keep the session for') as HTMLSelectElement).value).toBe('24h');
    fireEvent.click(screen.getByRole('radio', { name: /Wait for me/ }));
    expect(updateSettings).toHaveBeenLastCalledWith({ runEnd: { mode: 'wait', window: '24h' } });
    fireEvent.change(screen.getByLabelText('Keep the session for'), { target: { value: '7d' } });
    expect(updateSettings).toHaveBeenLastCalledWith({ runEnd: { mode: 'end', window: '7d' } });
  });

  it('speaks Polish and shows the saved choice', () => {
    setLocalePreference('pl');
    settings = { runEnd: { mode: 'wait', window: '1h' } };
    render(<RunEndPanel />);
    expect(screen.getByRole('radio', { name: /Czekaj na mnie/ }).getAttribute('aria-checked')).toBe('true');
    expect((screen.getByLabelText('Trzymaj sesję przez') as HTMLSelectElement).value).toBe('1h');
  });
});
