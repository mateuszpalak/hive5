import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { OrgSetup } from '@hive/contracts';

const navigate = vi.fn();
let admin = false;
let setup: OrgSetup;
const agents = [
  { id: 'g1', name: 'Guide', source: 'marketplace', sourceSlug: 'hive5-guide' },
  { id: 'a2', name: 'Reviewer', source: 'custom', sourceSlug: null },
];

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('./team-templates', () => ({ openNewAgent: vi.fn() }));
vi.mock('./api', () => ({ useAgents: () => ({ data: agents }) }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/use-media-query')),
  useSession: () => ({ org: { id: 'o1' }, hasRole: () => admin }),
  CreateProjectDialog: ({ open }: { open: boolean }) => {
    const [mountedOpen] = useState(open);
    return open ? <p>{mountedOpen ? 'wizard lost its state' : 'wizard'}</p> : null;
  },
  api: {
    get: async (url: string) => {
      if (url === '/api/agents/setup-status') return { status: setup };
      throw new Error(`unexpected GET ${url}`);
    },
  },
}));

const { GuideSetupSlot } = await import('./GuideSetupCard');

const base: OrgSetup = {
  role: 'member',
  devices: [],
  aiAccounts: [],
  installed: [],
  modulesOff: [],
  projects: ['Web'],
  people: 2,
  agents: [{ name: 'Guide', builtIn: true }],
  missing: [],
};

let qc: QueryClient;

function renderSlot(agentId: string) {
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <GuideSetupSlot channelId="c1" agentId={agentId} focusComposer={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  admin = false;
  setup = { ...base, missing: ['device', 'ai_provider', 'agents'] };
  navigate.mockClear();
});
afterEach(cleanup);

describe('Guide setup card', () => {
  it('shows only in the DM with the Guide', () => {
    renderSlot('a2');
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('lists the missing steps, says why the Guide cannot answer yet, and opens the place for each', async () => {
    renderSlot('g1');
    const card = await screen.findByRole('region', { name: 'Konfiguracja Hive5' });
    expect(within(card).getByText('Zostały 3 kroki')).toBeTruthy();
    expect(within(card).getByText(/Odpowiem, gdy będziesz mieć urządzenie online/)).toBeTruthy();
    expect(within(card).getByText('Dodaj urządzenie')).toBeTruthy();
    expect(within(card).getByText('Poproś administratora o instalację Claude w Marketplace.')).toBeTruthy();
    expect(within(card).queryByRole('button', { name: 'Otwórz: Zainstaluj Claude' })).toBeNull();

    fireEvent.click(within(card).getByRole('button', { name: 'Otwórz: Dodaj urządzenie' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'devices' } });
  });

  it('gives an admin the Marketplace page for the provider', async () => {
    admin = true;
    renderSlot('g1');
    const card = await screen.findByRole('region', { name: 'Konfiguracja Hive5' });
    fireEvent.click(within(card).getByRole('button', { name: 'Otwórz: Zainstaluj Claude' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/marketplace/item/$kind/$slug', params: { kind: 'provider', slug: 'claude' } });
  });

  it('keeps the project wizard open when creating the project was the last missing step', async () => {
    setup = { ...base, projects: [], missing: ['project'] };
    renderSlot('g1');
    const card = await screen.findByRole('region', { name: 'Konfiguracja Hive5' });
    fireEvent.click(within(card).getByRole('button', { name: 'Otwórz: Utwórz projekt' }));
    setup = { ...base, missing: [] };
    await qc.invalidateQueries();
    await waitFor(() => expect(screen.queryByRole('region')).toBeNull());
    expect(screen.getByText('wizard')).toBeTruthy();
  });

  it('disappears when nothing is missing', async () => {
    setup = { ...base, missing: [] };
    renderSlot('g1');
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByRole('region')).toBeNull();
  });
});
