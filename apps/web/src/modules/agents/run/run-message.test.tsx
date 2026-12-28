import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentRunDetails, RunStatus } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';

const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/composer-tokens')),
  api: { post: (...a: unknown[]) => post(...a), get: () => Promise.resolve({ comments: [] }) },
  useSession: () => ({ user: { id: 'u1' }, org: { id: 'o1' } }),
}));
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => vi.fn(), useLocation: () => '' }));

const { RunMessage } = await import('./RunMessage');

afterEach(() => {
  cleanup();
  post.mockReset();
  setLocalePreference('pl');
});

let changeStatus: (now: RunStatus) => void;
function show(over: Partial<AgentRunDetails> = {}, status: RunStatus = 'running') {
  setLocalePreference('en');
  const run = { id: 'r1', actingUserId: 'u1', runner: 'device:d1', runtime: 'device', context: {}, prompt: 'x', error: null, ...over } as AgentRunDetails;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const page = (now: RunStatus) => (
    <QueryClientProvider client={client}>
      <RunMessage run={run} status={now} review={null} onShowComment={vi.fn()} />
    </QueryClientProvider>
  );
  const { rerender } = render(page(status));
  changeStatus = (now) => rerender(page(now));
  return screen.getByRole('textbox', { name: 'Message for the agent' }) as HTMLTextAreaElement;
}

describe('the message field while the agent works', () => {
  it('sends a correction on Enter, keeps Shift+Enter as a newline and clears after sending', async () => {
    post.mockResolvedValue({ ok: true });
    const field = show();
    expect((screen.getByTestId('run-message-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'use the existing helper' } });
    fireEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    expect(post).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/r1/steer', { text: 'use the existing helper' }));
    await waitFor(() => expect(field.value).toBe(''));
  });

  it('keeps the text when sending fails, and does not send a blank one', async () => {
    post.mockRejectedValue(new Error('offline'));
    const field = show();
    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(post).not.toHaveBeenCalled();
    fireEvent.change(field, { target: { value: 'keep me' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    await waitFor(() => expect((screen.getByTestId('run-message-send') as HTMLButtonElement).disabled).toBe(false));
    expect(field.value).toBe('keep me');
  });

  it('keeps a half-written message when the run ends', () => {
    fireEvent.change(show(), { target: { value: 'also the docs' } });
    changeStatus('succeeded');
    expect((screen.getByRole('textbox', { name: 'Message for the agent' }) as HTMLTextAreaElement).value).toBe('also the docs');
  });

  it.each([
    ['of another person', { actingUserId: 'u2' }, 'running', /works for another person/],
    ['that takes no corrections', { runner: 'server', runtime: 'sdk' }, 'running', /does not take corrections/],
    ['that has not started', {}, 'queued', /once the run starts/],
  ] as const)('is off for a run %s and says why', (_name, over, status, reason) => {
    const field = show(over, status);
    expect(field.disabled).toBe(true);
    expect(field.placeholder).toMatch(reason);
  });
});
