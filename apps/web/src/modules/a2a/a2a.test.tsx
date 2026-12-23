import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RemoteAgent } from '@hive/contracts';
import { authBody, curlExample, emptyForm, formFromAgent, statusTone, taskTone, toCreateBody, validateForm } from './logic';
import type { ExposedAgentView } from './types';

const calls: { method: string; url: string; body?: unknown }[] = [];
let isAdmin = true;
let pendingPut: Promise<unknown> | null = null;

const exposed: ExposedAgentView[] = [
  {
    agentId: 'a1',
    slug: 'code-reviewer',
    name: 'Code Reviewer',
    avatar: null,
    role: 'Recenzent kodu',
    published: true,
    cardPublic: true,
    customSkills: null,
    skills: [{ id: 'review', name: 'Review', description: '', tags: [] }],
    cardUrl: 'https://hive.test/a2a/org/code-reviewer/.well-known/agent-card.json',
    endpointUrl: 'https://hive.test/a2a/org/code-reviewer',
    updatedAt: null,
  },
  {
    ...({} as ExposedAgentView),
    agentId: 'a2',
    slug: 'qa',
    name: 'QA',
    avatar: null,
    role: '',
    published: false,
    cardPublic: true,
    customSkills: null,
    skills: [],
    cardUrl: 'u2',
    endpointUrl: 'e2',
    updatedAt: null,
  },
];

const remote: RemoteAgent = {
  id: 'r1',
  orgId: 'o1',
  slug: 'pogoda',
  name: 'Pogoda',
  cardUrl: 'https://weather.test/.well-known/agent-card.json',
  card: {
    name: 'Pogoda',
    description: 'Prognozy pogody',
    version: '1.0.0',
    url: 'https://weather.test/a2a',
    protocolVersion: '1.0',
    provider: { organization: 'Meteo' },
    capabilities: { streaming: true, pushNotifications: false },
    defaultInputModes: [],
    defaultOutputModes: [],
    skills: [{ id: 'forecast', name: 'Prognoza', description: '', tags: [] }],
  },
  auth: { kind: 'bearer', configured: true },
  enabled: true,
  status: 'auth_failed',
  statusMessage: 'Zdalny agent odrzucił uwierzytelnienie',
  createdBy: 'u1',
  createdAt: '2026-11-26T10:00:00Z',
  updatedAt: '2026-11-26T10:00:00Z',
  lastCheckedAt: '2026-11-26T10:00:00Z',
};

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/settings/header-actions')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => isAdmin }),
  useWsEvent: () => {},
  api: {
    get: async (url: string) => {
      calls.push({ method: 'GET', url });
      if (url === '/api/a2a/exposures') return { agents: exposed };
      if (url === '/api/a2a/remote-agents') return { remoteAgents: [remote] };
      if (url.endsWith('/tokens'))
        return { tokens: [{ id: 't1', agentId: 'a1', userId: 'u1', userName: 'Ala', name: 'CRM partnera', createdAt: '2026-12-01T10:00:00Z', lastUsedAt: null, expiresAt: '2027-03-01T10:00:00Z' }] };
      if (url.endsWith('/card')) return { card: { name: 'Code Reviewer' } };
      return {};
    },
    post: async (url: string, body: unknown) => {
      calls.push({ method: 'POST', url, body });
      if (url.endsWith('/tokens')) return { token: 'hivea2a_new', info: {} };
      return { remoteAgent: { ...remote, id: 'r2', slug: 'nowy', name: 'Nowy' } };
    },
    put: async (url: string, body: unknown) => {
      calls.push({ method: 'PUT', url, body });
      if (pendingPut) return pendingPut;
      return { agent: { ...exposed[1]!, published: true } };
    },
    patch: async (url: string, body: unknown) => {
      calls.push({ method: 'PATCH', url, body });
      return { remoteAgent: remote };
    },
    delete: async (url: string) => {
      calls.push({ method: 'DELETE', url });
    },
  },
}));

const { A2APanel } = await import('./A2APanel');

function wrap(node: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{node}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
  calls.length = 0;
  isAdmin = true;
  pendingPut = null;
});

describe('logic', () => {
  it('validates the add form', () => {
    expect(validateForm({ ...emptyForm, cardUrl: 'nie-url' }).cardUrl).toBeTruthy();
    expect(validateForm({ ...emptyForm, cardUrl: 'ftp://x' }).cardUrl).toMatch(/http/);
    expect(validateForm({ ...emptyForm, cardUrl: 'https://x', slug: 'Zły slug' }).slug).toBeTruthy();
    expect(validateForm({ ...emptyForm, cardUrl: 'https://x', authKind: 'bearer' }).token).toBeTruthy();
    expect(validateForm({ ...emptyForm, cardUrl: 'https://x', authKind: 'api_key', headerName: 'zły nagłówek', key: 'k' }).headerName).toBeTruthy();
    expect(validateForm({ ...emptyForm, cardUrl: 'https://x', authKind: 'bearer', token: 't' })).toEqual({});
    expect(validateForm({ ...emptyForm, cardUrl: 'whatever', authKind: 'bearer' }, 'edit')).toEqual({});
  });

  it('builds request bodies', () => {
    expect(toCreateBody({ ...emptyForm, cardUrl: ' https://x ', name: ' ', slug: 'abc', authKind: 'bearer', token: ' t ' })).toEqual({
      cardUrl: 'https://x',
      slug: 'abc',
      auth: { kind: 'bearer', token: 't' },
    });
    expect(authBody({ ...emptyForm, authKind: 'api_key', headerName: 'X-Key', key: '' })).toEqual({ kind: 'api_key', headerName: 'X-Key' });
    expect(formFromAgent({ ...remote, auth: { kind: 'api_key', headerName: 'X-K', configured: true } })).toMatchObject({ slug: 'pogoda', authKind: 'api_key', headerName: 'X-K', token: '' });
  });

  it('maps tones and builds the curl example', () => {
    expect(statusTone('ok', true)).toBe('success');
    expect(statusTone('ok', false)).toBe('neutral');
    expect(statusTone('unreachable', true)).toBe('danger');
    expect(taskTone('input-required')).toBe('warning');
    expect(curlExample('https://h/a2a/o/a')).toContain('"method":"message/send"');
  });
});

describe('A2APanel', () => {
  it('lists published agents with card URLs and remote agents with their status', async () => {
    render(wrap(<A2APanel />));
    expect(await screen.findByText('Code Reviewer')).toBeTruthy();
    expect(screen.getByText('Opublikowany')).toBeTruthy();
    expect(screen.getByText('Prywatny')).toBeTruthy();
    expect(screen.getByText(exposed[0]!.cardUrl)).toBeTruthy();
    expect(await screen.findByText('Pogoda')).toBeTruthy();
    expect(screen.getByText('@pogoda')).toBeTruthy();
    expect(screen.getByText('Błąd uwierzytelnienia')).toBeTruthy();
    expect(screen.getByText('Prognoza')).toBeTruthy();
  });

  it('creates a token for one agent, shows it once and revokes a token', async () => {
    isAdmin = false;
    render(wrap(<A2APanel />));
    fireEvent.click(await screen.findByRole('button', { name: 'Tokeny' }));
    const dialog = await screen.findByRole('dialog', { name: 'Tokeny A2A: Code Reviewer' });
    fireEvent.change(within(dialog).getByLabelText('Który system go używa'), { target: { value: ' CI ' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Utwórz token' }));
    expect(await within(dialog).findByDisplayValue('hivea2a_new')).toBeTruthy();
    expect(calls).toContainEqual({ method: 'POST', url: '/api/a2a/exposures/a1/tokens', body: { name: 'CI', expiresInDays: 90 } });
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Unieważnij CRM partnera' }));
    await waitFor(() => expect(calls).toContainEqual({ method: 'DELETE', url: '/api/a2a/exposures/a1/tokens/t1' }));
  });

  it('publishes an agent with the switch', async () => {
    render(wrap(<A2APanel />));
    await screen.findByText('QA');
    const switches = screen.getAllByRole('switch', { name: 'Publikuj' });
    fireEvent.click(switches[1]!);
    await waitFor(() => expect(calls.find((c) => c.method === 'PUT')).toEqual({ method: 'PUT', url: '/api/a2a/exposures/a2', body: { enabled: true } }));
  });

  it('flips the switch right away, locks only that row while saving and rolls back on error', async () => {
    let fail!: (err: Error) => void;
    pendingPut = new Promise((_resolve, reject) => (fail = reject));
    render(wrap(<A2APanel />));
    await screen.findByText('QA');
    const qa = () => screen.getAllByRole('switch', { name: 'Publikuj' })[1]!;
    const reviewer = () => screen.getAllByRole('switch', { name: 'Publikuj' })[0]!;
    fireEvent.click(qa());
    await waitFor(() => expect(qa().getAttribute('aria-checked')).toBe('true'));
    expect((qa() as HTMLButtonElement).disabled).toBe(true);
    expect((reviewer() as HTMLButtonElement).disabled).toBe(false);
    fail(new Error('Serwer Hive5 odpowiada, ale żądanie PUT /api/a2a/exposures/a2 zostało zablokowane.'));
    await waitFor(() => expect(qa().getAttribute('aria-checked')).toBe('false'));
    expect((qa() as HTMLButtonElement).disabled).toBe(false);
  });

  it('shows what each switch does next to it', async () => {
    render(wrap(<A2APanel />));
    await screen.findByText('QA');
    expect(screen.getByText('Karta publiczna', { selector: 'label' })).toBeTruthy();
    expect(screen.getAllByText('Publikuj', { selector: 'label' })).toHaveLength(2);
  });

  it('adds a remote agent through the dialog with validation', async () => {
    render(wrap(<A2APanel />));
    fireEvent.click(await screen.findByRole('button', { name: /Dodaj agenta/ }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /Dodaj$/ }));
    expect(await within(dialog).findByText(/Podaj adres URL karty/)).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText('Adres karty agenta'), { target: { value: 'https://nowy.test' } });
    fireEvent.change(within(dialog).getByLabelText('Uwierzytelnienie'), { target: { value: 'bearer' } });
    fireEvent.change(within(dialog).getByLabelText('Token'), { target: { value: 'tajne' } });
    fireEvent.click(within(dialog).getByRole('button', { name: /Dodaj$/ }));
    await waitFor(() =>
      expect(calls.find((c) => c.method === 'POST')).toEqual({ method: 'POST', url: '/api/a2a/remote-agents', body: { cardUrl: 'https://nowy.test', auth: { kind: 'bearer', token: 'tajne' } } }),
    );
  });

  it('hides admin actions from members', async () => {
    isAdmin = false;
    render(wrap(<A2APanel />));
    await screen.findByText('Pogoda');
    expect(screen.queryByRole('button', { name: /Dodaj agenta/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Usuń' })).toBeNull();
    expect(screen.getByText(/Publikować agenty mogą administratorzy/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Testuj/ })).toBeTruthy();
  });
});
