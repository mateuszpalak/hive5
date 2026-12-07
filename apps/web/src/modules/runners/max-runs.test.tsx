import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';

const configureRunner = vi.fn();
const success = vi.fn();
const error = vi.fn();

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  platform: { core: { configureRunner: (...a: unknown[]) => configureRunner(...a) }, serverUrl: () => 'https://hive.test' },
  useSession: () => ({ org: { id: 'o' }, user: { id: 'u' } }),
  runnerStateLabel: () => ({ tone: 'neutral', label: '' }),
}));
vi.mock('@/ui', async () => ({ ...(await vi.importActual<object>('@/ui')), toast: { success: (...a: unknown[]) => success(...a), error: (...a: unknown[]) => error(...a) } }));

const { MaxRunsSetting, maxRunsChoices } = await import('./ThisDevice');

const wrap = (current: number, enabled = true) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MaxRunsSetting current={current} enabled={enabled} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  setLocalePreference('en');
  configureRunner.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  configureRunner.mockReset();
  success.mockReset();
  error.mockReset();
  setLocalePreference('pl');
});

describe('D81: agents at once on this computer', () => {
  it('offers 1 to 10 and keeps a larger stored value in the list', () => {
    expect(maxRunsChoices(2)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(maxRunsChoices(16)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 16]);
  });

  it('shows the current limit and saves a new one through Hive5 Core, keeping sharing as it is', async () => {
    wrap(2, false);
    const select = screen.getByLabelText('Agents at once on this computer') as HTMLSelectElement;
    expect(select.value).toBe('2');
    expect(screen.getByRole('option', { name: '2 runs (default)' })).toBeTruthy();
    fireEvent.change(select, { target: { value: '4' } });
    await waitFor(() => expect(success).toHaveBeenCalledWith('This computer now takes 4 runs at once'));
    expect(configureRunner).toHaveBeenCalledWith({ server: 'https://hive.test', maxConcurrentRuns: 4, enable: false });
  });

  it('says when saving failed', async () => {
    configureRunner.mockRejectedValue(new Error('Hive5 Core is not running'));
    wrap(3);
    fireEvent.change(screen.getByLabelText('Agents at once on this computer'), { target: { value: '1' } });
    await waitFor(() => expect(error).toHaveBeenCalled());
    expect(error.mock.calls[0]![1]).toEqual({ description: 'Hive5 Core is not running' });
  });
});
