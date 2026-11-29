import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { API_CONTRACT_REVISION } from '@hive/contracts';
import { reportContractMismatch, serverContract } from '@/lib/server-contract';
import { AppGate } from './App';
import { ServerContractBanner } from './ServerContractBanner';

const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  serverContract.reset();
});

describe('contract mismatch in the UI (PLQ-422)', () => {
  it('/api/me with unexpected data: a clear page instead of a crash in the shell', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const health = { ok: true, version: '1.9.0', contractRevision: API_CONTRACT_REVISION, capabilities: [] };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith('/api/health') ? health : { user: { id: 'u1' }, orgs: 'none' }), { status: 200 })),
    );
    wrap(<AppGate />);
    expect(await screen.findByText('Serwer zwrócił nieoczekiwane dane')).toBeTruthy();
    expect(screen.getByText(/Zaktualizuj serwer lub aplikację/)).toBeTruthy();
    // the server's revision and version come from the health check the page runs
    await waitFor(() =>
      expect(screen.getByTestId('contract-error-details').textContent).toBe(`GET /api/me · kontrakt serwera: ${API_CONTRACT_REVISION} (Hive5 1.9.0), aplikacji: ${API_CONTRACT_REVISION}`),
    );
    expect(screen.getByRole('button', { name: 'Spróbuj ponownie' })).toBeTruthy();
    expect(screen.queryByText('Brak połączenia z serwerem')).toBeNull();
  });

  it('a mismatch on another endpoint shows a strip in the shell even when the revisions agree', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ ok: true, contractRevision: API_CONTRACT_REVISION, capabilities: [] }), { status: 200 })),
    );
    wrap(<ServerContractBanner />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.queryByTestId('contract-mismatch')).toBeNull();
    act(() => reportContractMismatch({ endpoint: 'GET /api/agents', message: 'x' }));
    const strip = await screen.findByTestId('contract-mismatch');
    expect(strip.textContent).toContain('Serwer zwrócił nieoczekiwane dane');
    expect(strip.textContent).toContain('GET /api/agents');
  });
});
