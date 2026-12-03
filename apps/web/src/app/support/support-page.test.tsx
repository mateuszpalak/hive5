import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { API_CONTRACT_REVISION, SERVER_CAPABILITIES } from '@hive/contracts';

const h = vi.hoisted(() => ({ health: {} as Record<string, unknown>, shortcuts: vi.fn(), palette: vi.fn(), search: {} as Record<string, unknown>, hash: '' }));

// like the real client: the response goes through the contract schema
vi.mock('@/lib/api', () => ({
  api: { get: vi.fn(async (_path: string, schema?: { parse: (v: unknown) => unknown }) => (schema ? schema.parse(h.health) : h.health)) },
  ContractError: class extends Error {},
}));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/support', search: h.search, hash: h.hash } }),
  Link: ({ children, search, to, ...rest }: { children: React.ReactNode; search?: Record<string, unknown>; to: string } & Record<string, unknown>) => (
    <a {...rest} href={to} data-search={JSON.stringify(search ?? {})}>
      {children}
    </a>
  ),
}));
vi.mock('@/lib/commands', () => ({ openShortcutsHelp: h.shortcuts, openCommandPalette: h.palette }));
vi.mock('@/lib/hooks', () => ({ useWsStatus: () => 'open' }));

import { SupportPage } from './SupportPage';

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <SupportPage />
    </QueryClientProvider>,
  );
}

const writeText = vi.fn(async () => {});

describe('<SupportPage> (PLQ-466)', () => {
  beforeEach(() => {
    h.health = { ok: true, version: '1.4.0', contractRevision: API_CONTRACT_REVISION, capabilities: [...SERVER_CAPABILITIES] };
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    writeText.mockClear();
    h.shortcuts.mockClear();
    // most cases are about the report: its tab (?tab=report)
    h.search = { tab: 'report' };
    h.hash = '';
  });
  afterEach(cleanup);

  it('hides the contact card when the server has no support contact', async () => {
    h.search = {};
    renderPage();
    expect(await screen.findByText('Skróty klawiaturowe')).toBeTruthy();
    expect(screen.queryByText('Kontakt z pomocą')).toBeNull();
    cleanup();
    h.search = { tab: 'report' };
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Zgłoś problem' })).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Treść zgłoszenia') as HTMLTextAreaElement).value).toContain('Serwer: wersja 1.4.0'));
    expect(screen.queryByRole('button', { name: 'Wyślij e-mailem' })).toBeNull();
  });

  it('shows the configured link and e-mail, and offers sending the report by e-mail', async () => {
    h.health = { ...h.health, support: { url: 'https://support.example.test/hive/', email: 'pomoc@example.test' } };
    h.search = {};
    renderPage();
    expect(await screen.findByText('Kontakt z pomocą')).toBeTruthy();
    expect(screen.getByRole('link', { name: /support\.example\.test\/hive/ }).getAttribute('href')).toBe('https://support.example.test/hive/');
    expect(screen.getByRole('link', { name: 'pomoc@example.test' }).getAttribute('href')).toBe('mailto:pomoc@example.test');
    cleanup();
    h.search = { tab: 'report' };
    renderPage();
    expect(await screen.findByRole('button', { name: 'Wyślij e-mailem' })).toBeTruthy();
  });

  it('drops a malformed contact instead of failing the page', async () => {
    h.health = { ...h.health, support: { url: 'javascript:alert(1)' } };
    renderPage();
    await waitFor(() => expect((screen.getByLabelText('Treść zgłoszenia') as HTMLTextAreaElement).value).toContain('Serwer: wersja 1.4.0'));
    expect(screen.queryByText('Kontakt z pomocą')).toBeNull();
  });

  it('copies the report with what the person typed into it', async () => {
    renderPage();
    const field = screen.getByLabelText('Treść zgłoszenia') as HTMLTextAreaElement;
    await waitFor(() => expect(field.value).toContain('Serwer: wersja 1.4.0'));
    fireEvent.change(field, { target: { value: `${field.value}Nie wysyła się wiadomość.` } });
    fireEvent.click(screen.getByRole('button', { name: 'Kopiuj zgłoszenie' }));
    expect(writeText).toHaveBeenCalledTimes(1);
    const copied = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(copied).toContain('Hive5: zgłoszenie problemu');
    expect(copied).toContain('Nie wysyła się wiadomość.');
    // "Start over" brings back the generated text
    fireEvent.click(screen.getByRole('button', { name: 'Zacznij od nowa' }));
    expect(field.value).not.toContain('Nie wysyła się wiadomość.');
  });

  it('opens the full shortcuts list from the Help tab', async () => {
    h.search = {};
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Wszystkie skróty' }));
    expect(h.shortcuts).toHaveBeenCalledTimes(1);
  });

  it('has Help and Report a problem as tabs (D59); the report link (#zglos-problem) opens the report tab', async () => {
    h.search = {};
    renderPage();
    expect(screen.getByRole('tab', { name: 'Pomoc' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: 'Zgłoś problem' }).getAttribute('data-search')).toBe(JSON.stringify({ tab: 'report' }));
    expect(screen.queryByLabelText('Treść zgłoszenia')).toBeNull();
    cleanup();
    h.hash = 'zglos-problem';
    renderPage();
    expect(screen.getByRole('tab', { name: 'Zgłoś problem' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText('Treść zgłoszenia')).toBeTruthy();
  });
});
