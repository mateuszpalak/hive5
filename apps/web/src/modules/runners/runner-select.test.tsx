import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';

const h = vi.hoisted(() => ({ get: vi.fn(), serverAgents: false }));
vi.mock('@/lib/api', () => ({ api: { get: h.get }, ApiError: class extends Error {} }));
vi.mock('@/app/session', () => ({ useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => false }) }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, search }: { children: ReactNode; search: { tab: string } }) => <a href={`/settings?tab=${search.tab}`}>{children}</a>,
}));

const { RunnerField, RunnerSelect, RunWhereField } = await import('./RunnerSelect');
const { registerModuleContributions } = await import('@/lib/provides');

registerModuleContributions([
  {
    id: 'agents',
    provides: {
      useServerAgents: () => h.serverAgents,
      ServerSandboxWarning: ({ target }) => (target === 'server' && h.serverAgents ? <p data-testid="server-sandbox-warning">No sandbox</p> : null),
    },
  },
]);

const devices = [
  { id: 'd1', name: 'Desk', online: true, ownerId: 'u1', revokedAt: null },
  { id: 'd2', name: 'Laptop', online: false, ownerId: 'u1', revokedAt: null },
  { id: 'd3', name: 'Old', online: false, ownerId: 'u1', revokedAt: '2026-12-01T00:00:00.000Z' },
  { id: 'x1', name: 'Shared by Ann', online: true, ownerId: 'u2', ownerName: 'Ann', revokedAt: null },
];

h.get.mockImplementation(async (url: string) => {
  if (url === '/api/agents/runtime') return { server: 'off', sandbox: 'none', serverAgents: false };
  if (url === '/api/runners/devices') return { devices };
  throw new Error(`unexpected ${url}`);
});

const wrap = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const options = () => Array.from(document.querySelectorAll('option')).map((o) => [o.value, o.textContent]);

afterEach(() => {
  cleanup();
  h.serverAgents = false;
  setLocalePreference('pl');
});

describe('RunnerSelect (D65)', () => {
  it('offers the preferred-device default and only my own, not revoked devices', async () => {
    setLocalePreference('en');
    wrap(<RunnerSelect value={null} onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options()).toEqual([
      ['', 'Default: your preferred device'],
      ['device:d1', 'Desk · online'],
      ['device:d2', 'Laptop · offline'],
    ]);
  });

  it("shows `my-device` as the default and another person's device as unknown", async () => {
    setLocalePreference('en');
    wrap(<RunnerSelect value="my-device" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('');
    cleanup();

    wrap(<RunnerSelect value="device:x1" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options().map(([v]) => v)).toEqual(['', 'device:d1', 'device:d2', 'device:x1']);
    expect(screen.getByRole('option', { name: 'Unknown device' })).toBeTruthy();
  });

  it('the default clears the choice', async () => {
    const onChange = vi.fn();
    wrap(<RunnerSelect value="device:d1" onChange={onChange} />);
    await screen.findByRole('option', { name: /Desk/ });
    fireEvent.change(screen.getByRole('combobox'), { target: { value: '' } });
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('the field links to Settings → Devices, in English and Polish', async () => {
    setLocalePreference('en');
    wrap(<RunnerField label="Where to run" value={null} onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(screen.getByRole('link', { name: 'Settings → Devices' }).getAttribute('href')).toBe('/settings?tab=devices');
    cleanup();

    setLocalePreference('pl');
    wrap(<RunnerField label="Gdzie uruchomić" value={null} onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(screen.getByRole('option', { name: 'Domyślnie: Twoje preferowane urządzenie' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Ustawienia → Urządzenia' })).toBeTruthy();
  });
});

describe('RunnerSelect and the transitional server mode (PLQ-575, D60 h2)', () => {
  it('does not offer the server while the mode is off; a stored server value shows as off', async () => {
    setLocalePreference('en');
    wrap(<RunnerSelect value="my-device" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options().map(([v]) => v)).toEqual(['', 'device:d1', 'device:d2']);
    cleanup();

    wrap(<RunnerSelect value="server" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options().map(([v]) => v)).toEqual(['', 'server', 'device:d1', 'device:d2']);
    expect(screen.getByRole('option', { name: 'Hive5 server (off: runs on your device instead)' })).toBeTruthy();
  });

  it('offers the server while the mode is on, and the field keeps the "No sandbox" warning', async () => {
    h.serverAgents = true;
    wrap(<RunnerField label="Gdzie uruchomić" value="server" onChange={() => {}} />);
    await screen.findByRole('option', { name: /Desk/ });
    expect(options().map(([v]) => v)).toEqual(['', 'server', 'device:d1', 'device:d2']);
    expect(screen.getByRole('option', { name: 'Serwer Hive5' })).toBeTruthy();
    expect(screen.getByTestId('server-sandbox-warning')).toBeTruthy();
  });
});

describe('RunWhereField help (PLQ-723)', () => {
  it('shows a one-line hint and the full rules one click away, in English and Polish', async () => {
    setLocalePreference('en');
    wrap(<RunWhereField value={null} onChange={() => {}} authorId="u1" />);
    expect(screen.getByText(/Automatic starts run here, sandboxed/)).toBeTruthy();
    expect(screen.queryByText(/the author is told/)).toBeNull();
    const more = screen.getByRole('button', { name: 'More' });
    expect(more.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(more);
    expect(screen.getByText(/then they are blocked and the author is told\. Changing the author does not move the device\./)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Less' }).getAttribute('aria-expanded')).toBe('true');
    cleanup();

    setLocalePreference('pl');
    wrap(<RunWhereField value={null} onChange={() => {}} authorId="u1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Więcej' }));
    expect(screen.getByText(/a autor dostaje powiadomienie\. Zmiana autora nie przenosi urządzenia\./)).toBeTruthy();
  });
});
