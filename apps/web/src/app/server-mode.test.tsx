import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

/**
 * PLQ-575 (D60 h2): the server as a runner exists only in the transitional server mode. Off (the
 * default): no "No sandbox" warning for the server, no server option in the runner selector (a
 * stored `server` value shows as off). On: admins see a strip saying the mode is transitional.
 */

const h = vi.hoisted(() => ({ get: vi.fn(), admin: true }));
vi.mock('@/lib/api', () => ({ api: { get: h.get }, ApiError: class extends Error {} }));
vi.mock('./session', () => ({ useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => h.admin }) }));

const { ServerModeBanner, ServerSandboxWarning } = await import('./ServerSandbox');
const { RunnerSelect } = await import('./RunnerSelect');

afterEach(() => {
  cleanup();
  h.get.mockReset();
  h.admin = true;
  sessionStorage.clear();
  setLocalePreference('pl');
});

const runtime = (res: unknown) =>
  h.get.mockImplementation(async (url: string) => {
    if (url === '/api/agents/runtime') return res;
    if (url === '/api/runners/devices') return { devices: [{ id: 'd1', name: 'Desk', online: true, ownerId: 'u1' }] };
    throw new Error(`unexpected ${url}`);
  });

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      {node}
      <span>ready</span>
    </QueryClientProvider>,
  );
}

const settle = () => new Promise((r) => setTimeout(r, 30));
const options = () => Array.from(document.querySelectorAll('option')).map((o) => o.value);

describe('server mode off (the default)', () => {
  it('shows no "No sandbox" warning for the server', async () => {
    setLocalePreference('en');
    runtime({ server: 'off', sandbox: 'none', serverAgents: false });
    wrap(<ServerSandboxWarning target="server" />);
    await screen.findByText('ready');
    await settle();
    expect(screen.queryByTestId('server-sandbox-warning')).toBeNull();
    expect(screen.queryByText('No sandbox')).toBeNull();
  });

  it('does not offer the server; a stored server value shows as off', async () => {
    setLocalePreference('en');
    runtime({ server: 'off', sandbox: 'none', serverAgents: false });
    wrap(<RunnerSelect value="my-device" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options()).toEqual(['my-device', 'device:d1']);
    cleanup();

    wrap(<RunnerSelect value="server" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options()).toEqual(['server', 'my-device', 'device:d1']);
    expect(screen.getByRole('option', { name: 'Hive5 server (off: runs on your device instead)' })).toBeTruthy();
  });

  it('shows no transitional-mode strip, not even to an admin', async () => {
    runtime({ server: 'off', sandbox: 'none', serverAgents: false });
    wrap(<ServerModeBanner />);
    await screen.findByText('ready');
    await settle();
    expect(screen.queryByTestId('server-mode-banner')).toBeNull();
  });
});

describe('server mode on (HIVE_LEGACY_SERVER_RUNTIME=1)', () => {
  it('offers the server and keeps the "No sandbox" warning', async () => {
    runtime({ server: 'core', sandbox: 'none', serverAgents: true });
    wrap(
      <>
        <RunnerSelect value="server" onChange={() => {}} />
        <ServerSandboxWarning target="server" />
      </>,
    );
    expect(await screen.findByTestId('server-sandbox-warning')).toBeTruthy();
    expect(options()).toEqual(['server', 'my-device', 'device:d1']);
    expect(screen.getByRole('option', { name: 'Serwer Hive5' })).toBeTruthy();
  });

  it('warns admins that the mode is transitional, in Polish and English; "Hide" hides it for the session', async () => {
    runtime({ server: 'core', sandbox: 'none', serverAgents: true });
    wrap(<ServerModeBanner />);
    expect((await screen.findByTestId('server-mode-banner')).textContent).toMatch(/tryb przejściowy.*zniknie w następnym wydaniu/);
    cleanup();

    setLocalePreference('en');
    wrap(<ServerModeBanner />);
    const banner = await screen.findByTestId('server-mode-banner');
    expect(banner.textContent).toMatch(/transitional mode.*will be removed in the next release/);
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByTestId('server-mode-banner')).toBeNull();
    cleanup();
    wrap(<ServerModeBanner />);
    await screen.findByText('ready');
    await settle();
    expect(screen.queryByTestId('server-mode-banner')).toBeNull();
  });

  it('is not shown to members, nor by a server that does not report the mode', async () => {
    h.admin = false;
    runtime({ server: 'core', sandbox: 'none', serverAgents: true });
    wrap(<ServerModeBanner />);
    await screen.findByText('ready');
    await settle();
    expect(screen.queryByTestId('server-mode-banner')).toBeNull();
    cleanup();

    h.admin = true;
    runtime({ server: 'core', sandbox: 'none' });
    wrap(<ServerModeBanner />);
    await screen.findByText('ready');
    await settle();
    expect(screen.queryByTestId('server-mode-banner')).toBeNull();
  });
});
