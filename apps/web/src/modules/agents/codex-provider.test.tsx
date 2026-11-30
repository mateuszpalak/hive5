import { useState, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProviderAccountStatus, ProviderInfo } from '@hive/contracts';
import { LimitMeter } from '@/ui';

const claude: ProviderInfo = {
  id: 'claude',
  name: 'Claude',
  description: '',
  version: '1.4.0',
  latestVersion: '1.4.0',
  versions: ['1.4.0'],
  updateAvailable: false,
  available: true,
  status: 'stable',
  login: 'cli_code',
  models: [
    { id: 'sonnet', label: 'Claude Sonnet' },
    { id: 'opus', label: 'Claude Opus' },
  ],
  changelog: [],
  installed: true,
};
const codex: ProviderInfo = { ...claude, id: 'codex', name: 'Codex', version: '1.0.0', status: 'experimental', login: 'device_code', models: [{ id: 'default', label: 'Domyślny model Codex' }] };

let statuses: Record<string, ProviderAccountStatus> = {};
const posts: { url: string; body: unknown }[] = [];

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => true }),
  platform: { openExternal: async () => {} },
  slotEntries: () => [],
  api: {
    get: async (url: string) => {
      const status = /\/providers\/([^/]+)\/status$/.exec(url)?.[1];
      if (status) return { status: statuses[status] ?? { provider: status, connected: false, checkedAt: '' } };
      return {};
    },
    post: async (url: string, body: unknown) => {
      posts.push({ url, body });
      if (url.endsWith('/login'))
        return { login: { loginId: 'l1', url: 'https://auth.example/device', userCode: 'ABCD-1234', mode: 'device_code', expiresAt: new Date(Date.now() + 600_000).toISOString() } };
      if (url.endsWith('/login/complete')) return { status: { provider: 'codex', connected: true, account: { email: 'ala@example.com' }, checkedAt: '' } };
      return {};
    },
  },
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, className }: { children: ReactNode; className?: string }) => (
    <a href="/settings?tab=ai-accounts" className={className}>
      {children}
    </a>
  ),
  useNavigate: () => () => {},
}));

const { LoginDialog } = await import('./AiAccountsPanel');
const { ProviderModelFields } = await import('./ProviderFields');

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
}

afterEach(() => {
  cleanup();
  statuses = {};
  posts.length = 0;
});

describe('Codex provider UI (PLQ-427)', () => {
  it('signs in with a device code: shows the code, confirms without pasting anything', async () => {
    wrap(<LoginDialog provider={codex} open onClose={() => {}} />);
    expect((await screen.findByTestId('device-code')).textContent).toBe('ABCD-1234');
    expect(screen.queryByPlaceholderText('Wklej kod autoryzacyjny')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Gotowe: sprawdź' }));
    await waitFor(() => expect(posts.find((p) => p.url.endsWith('/login/complete'))?.body).toEqual({ loginId: 'l1', code: 'device_code' }));
  });

  it('switching to Codex picks a Codex model and shows which account is used', async () => {
    statuses = { codex: { provider: 'codex', connected: false, error: 'Na serwerze nie ma programu „codex” (Codex CLI)', checkedAt: '' } };
    function Form() {
      const [v, setV] = useState({ provider: 'claude', model: 'opus' });
      return (
        <>
          <ProviderModelFields providers={[claude, codex]} provider={v.provider} model={v.model} onChange={(p) => setV((prev) => ({ ...prev, ...p }))} />
          <output data-testid="value">{`${v.provider}:${v.model}`}</output>
        </>
      );
    }
    wrap(<Form />);
    fireEvent.change(screen.getByLabelText('Dostawca AI'), { target: { value: 'codex' } });
    expect(screen.getByTestId('value').textContent).toBe('codex:default');
    expect(await screen.findByText(/nie ma programu „codex”/)).toBeTruthy();
    expect(screen.getByText('Nie połączono')).toBeTruthy();
    expect(screen.getByText(/Codex CLI \(codex app-server\)/)).toBeTruthy();
  });

  it('shows an unknown limit as „nieznane”, never as 0 %', () => {
    render(<LimitMeter label="Sesja (5 godzin)" usedPercent={null} resetsAt={null} />);
    expect(screen.getByText('Nieznane')).toBeTruthy();
    expect(screen.queryByText('0%')).toBeNull();
  });
});
