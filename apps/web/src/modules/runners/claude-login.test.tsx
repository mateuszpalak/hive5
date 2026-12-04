import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { platform } from '@/shell';

type LocalClaudeStatus = Awaited<ReturnType<typeof platform.core.claudeStatus>>;

const claudeStatus = vi.fn<() => Promise<LocalClaudeStatus>>();
const claudeLogin = vi.fn<() => Promise<LocalClaudeStatus>>();
const cancelClaudeLogin = vi.fn<() => Promise<boolean>>();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  platform: {
    kind: 'desktop',
    core: { available: true, claudeStatus: () => claudeStatus(), claudeLogin: () => claudeLogin(), cancelClaudeLogin: () => cancelClaudeLogin() },
  },
}));

import { LocalClaude } from './ThisDevice';

const signedOut: LocalClaudeStatus = { installed: true, path: '/usr/bin/claude', version: '2.1.0', loggedIn: false, email: null, plan: null, organization: null, authMethod: null, error: null };
const signedIn: LocalClaudeStatus = { ...signedOut, loggedIn: true, email: 'ala@example.com', plan: 'max', authMethod: 'claude.ai' };

function wrap() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const invalidate = vi.spyOn(qc, 'invalidateQueries');
  render(
    <QueryClientProvider client={qc}>
      <LocalClaude />
    </QueryClientProvider>,
  );
  return { invalidate };
}

afterEach(() => {
  cleanup();
  claudeStatus.mockReset();
  claudeLogin.mockReset();
  cancelClaudeLogin.mockReset();
});

// the test locale is Polish (the en strings are checked by the i18n catalog tests)
describe('Log in to Claude on this computer (PLQ-587)', () => {
  it('runs the login through the platform adapter and shows the new status', async () => {
    claudeStatus.mockResolvedValue(signedOut);
    let finish: (s: LocalClaudeStatus) => void = () => {};
    claudeLogin.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const { invalidate } = wrap();
    // a button, not a command to copy
    fireEvent.click(await screen.findByRole('button', { name: 'Zaloguj do Claude' }));
    expect(screen.queryByText('claude auth login')).toBeNull();
    expect(claudeLogin).toHaveBeenCalledTimes(1);
    expect(await screen.findByText(/Dokończ logowanie w przeglądarce/)).toBeTruthy();
    finish(signedIn);
    await waitFor(() => expect(screen.getByTestId('local-claude').textContent).toContain('Zalogowano: ala@example.com (max)'));
    // the server's view of the device login (device.providers) is read again
    expect(invalidate).toHaveBeenCalledWith(expect.objectContaining({ queryKey: ['runners'] }));
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['agents', 'provider-status'] });
  });

  it('shows why it failed and offers the terminal command as a fallback', async () => {
    claudeStatus.mockResolvedValue(signedOut);
    claudeLogin.mockRejectedValue(new Error('claude auth login did not finish within 5 minutes'));
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Zaloguj do Claude' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Logowanie nie zostało dokończone: claude auth login did not finish within 5 minutes');
    expect(screen.getByText('claude auth login')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Zaloguj do Claude' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('cancels a running login without an error', async () => {
    claudeStatus.mockResolvedValue(signedOut);
    let fail: (e: Error) => void = () => {};
    claudeLogin.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    cancelClaudeLogin.mockImplementation(async () => {
      fail(new Error('Claude login cancelled'));
      return true;
    });
    wrap();
    fireEvent.click(await screen.findByRole('button', { name: 'Zaloguj do Claude' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Anuluj' }));
    expect(cancelClaudeLogin).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Zaloguj do Claude' })).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the install command when the CLI is missing', async () => {
    claudeStatus.mockResolvedValue({ ...signedOut, installed: false, path: null, version: null, error: 'Claude Code CLI (claude) not found' });
    wrap();
    expect(await screen.findByText('npm install -g @anthropic-ai/claude-code && claude auth login')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zaloguj do Claude' })).toBeNull();
  });
});
