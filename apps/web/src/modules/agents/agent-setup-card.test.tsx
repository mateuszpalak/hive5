import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentDetails } from './types';

const updateSettings = vi.fn(async () => undefined);
const patch = vi.fn(async (_url: string, body: Record<string, unknown>) => ({ agent: { ...agent, ...body } }));
let settings: Record<string, unknown> = {};

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: unknown; to: string }) => <a href={to}>{children as never}</a>,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/use-media-query')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, projects: [], project: null, settings, updateSettings, hasRole: () => false }),
  coreKeys: { members: (id: string) => ['core', 'members', id] },
  api: {
    get: async (url: string) => {
      if (url === '/api/agents/options') return { providers: [], skills: [], apps: [] };
      if (url === '/api/runners/devices') return { devices: [] };
      throw new Error(`unexpected GET ${url}`);
    },
    patch: (url: string, body: Record<string, unknown>) => patch(url, body),
  },
}));

const agent = {
  id: 'a1',
  orgId: 'o1',
  name: 'Ula',
  avatar: '🐝',
  role: 'Pomocnik',
  description: '',
  persona: '',
  traits: [],
  instructions: '',
  model: 'sonnet',
  provider: 'claude',
  skills: [],
  apps: [],
  permissions: 'ask_first',
  knowledgeScope: { kind: 'org' },
  runnerTarget: 'server',
  lastRunAt: null,
} as unknown as AgentDetails;

const { AgentSetupCard } = await import('./AgentSetup');

function renderCard(onFirstTask = vi.fn()) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={qc}>
      <AgentSetupCard agent={agent} onFirstTask={onFirstTask} />
    </QueryClientProvider>,
  );
  return onFirstTask;
}

beforeEach(() => {
  settings = { agentSetup: { a1: { createdAt: '2026-11-28T10:00:00Z', collapsed: false } } };
  updateSettings.mockClear();
  patch.mockClear();
});
afterEach(cleanup);

describe('AgentSetupCard', () => {
  it('shows nothing for an agent without a checklist or after „Ukryj”', () => {
    settings = {};
    renderCard();
    expect(screen.queryByRole('region')).toBeNull();
    cleanup();
    settings = { agentSetup: { a1: { createdAt: 'x', dismissed: true } } };
    renderCard();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('lists the six steps with progress; „Zleć” goes to the first task; X hides it', () => {
    const onFirstTask = renderCard();
    const card = screen.getByRole('region', { name: 'Konfiguracja agenta Ula' });
    expect(within(card).getByText('0 z 6')).toBeTruthy();
    expect(within(card).getAllByRole('listitem')).toHaveLength(6);
    fireEvent.click(within(card).getByRole('button', { name: 'Zleć: Pierwsze zadanie' }));
    expect(onFirstTask).toHaveBeenCalled();
    fireEvent.click(within(card).getByRole('button', { name: 'Ukryj listę konfiguracji' }));
    expect(updateSettings).toHaveBeenCalledWith({ agentSetup: { a1: { createdAt: '2026-11-28T10:00:00Z', collapsed: false, dismissed: true } } });
  });

  it('collapses to one line with the next step', () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: /Dokończ konfigurację: Ula/ }));
    expect(screen.queryAllByRole('listitem')).toHaveLength(0);
    expect(screen.getByText('Dalej: instrukcje')).toBeTruthy();
    expect(updateSettings).toHaveBeenCalledWith({ agentSetup: { a1: { createdAt: '2026-11-28T10:00:00Z', collapsed: true } } });
  });

  it('a step opens its editor; saving updates the agent and ticks the step', async () => {
    renderCard();
    fireEvent.click(screen.getByRole('button', { name: 'Ustaw: Uprawnienia narzędzi' }));
    const dialog = screen.getByRole('dialog', { name: 'Uprawnienia narzędzi · Ula' });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Tylko odczyt/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Zapisz' }));
    await waitFor(() => expect(patch).toHaveBeenCalledWith('/api/agents/a1', expect.objectContaining({ permissions: 'read_only', name: 'Ula' })));
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ agentSetup: { a1: { createdAt: '2026-11-28T10:00:00Z', collapsed: false, done: ['permissions'] } } }));
  });
});
