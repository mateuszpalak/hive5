import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const state = { enabled: false, size: 'small' as 'small' | 'medium' };
const configure = vi.fn(async (s: typeof state) => {
  Object.assign(state, s);
  return { ...state };
});
const resetPosition = vi.fn(async () => {});

vi.mock('@/platform', async () => ({
  ...(await vi.importActual<object>('@/platform')),
  platform: { companion: { available: true, status: async () => ({ ...state }), configure, resetPosition } },
}));

const { GuideCompanionCard } = await import('./GuideCompanionCard');

afterEach(cleanup);

describe('Guide on the desktop settings (PLQ-692)', () => {
  it('is off by default and switches on with a size and a position reset', async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <GuideCompanionCard />
      </QueryClientProvider>,
    );
    const toggle = await screen.findByRole('switch', { name: 'Pokazuj Przewodnika na pulpicie' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    expect((screen.getByRole('button', { name: 'Przywróć pozycję' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(configure).toHaveBeenCalledWith({ enabled: true, size: 'small' }));
    fireEvent.change(await screen.findByLabelText('Rozmiar'), { target: { value: 'medium' } });
    await waitFor(() => expect(configure).toHaveBeenLastCalledWith({ enabled: true, size: 'medium' }));
    fireEvent.click(screen.getByRole('button', { name: 'Przywróć pozycję' }));
    await waitFor(() => expect(resetPosition).toHaveBeenCalledOnce());
  });
});
