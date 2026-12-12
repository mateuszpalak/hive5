import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: vi.fn() },
  useSession: () => ({ user: { id: 'u1' }, org: { id: 'o1' } }),
  useServerCapability: () => true,
}));

const { SteerBox } = await import('./RunWhere');

afterEach(() => {
  cleanup();
  post.mockReset();
  setLocalePreference('pl');
});

function wrap(ui: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('SteerBox (PLQ-681: the steer input is the shared composer)', () => {
  it('renders an autogrowing textarea in the run column with the send button inside the frame', () => {
    setLocalePreference('en');
    wrap(<SteerBox runId="r1" className="max-w-3xl" />);
    const section = screen.getByTestId('run-steer');
    expect(section.className).toContain('max-w-3xl');
    const field = screen.getByRole('textbox', { name: 'Correction for the agent' });
    expect(field.tagName).toBe('TEXTAREA');
    const send = screen.getByTestId('run-steer-send');
    expect(send.closest('.rounded-4xl')).toBe(field.closest('.rounded-4xl'));
    expect((send as HTMLButtonElement).disabled).toBe(true);
  });

  it('sends on Enter, keeps Shift+Enter as a newline and clears after sending', async () => {
    setLocalePreference('en');
    post.mockResolvedValue({ ok: true });
    wrap(<SteerBox runId="r1" />);
    const field = screen.getByRole('textbox', { name: 'Correction for the agent' });
    fireEvent.change(field, { target: { value: 'use the existing helper' } });
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(post).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/steer', { text: 'use the existing helper' }));
    await waitFor(() => expect((field as HTMLTextAreaElement).value).toBe(''));
  });

  it('does not send a blank correction', () => {
    wrap(<SteerBox runId="r1" />);
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(post).not.toHaveBeenCalled();
  });
});
