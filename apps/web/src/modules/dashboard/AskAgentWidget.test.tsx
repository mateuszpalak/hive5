import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const get = vi.fn();
const post = vi.fn();
const push = vi.fn();
const session = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) },
  useSession: () => session(),
  useWsEvent: vi.fn(),
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push } }), Link: () => null }));

import { AskAgentWidget } from './AskAgentWidget';

const PROJECTS = [
  { id: 'p1', name: 'Płatności' },
  { id: 'p2', name: 'Projekt testowy' },
];
const AGENT = { id: 'a1', slug: 'bug-triager', name: 'Bug Triager', avatar: null, role: 'Triaż błędów', disabledAt: null, invocationPolicy: { mode: 'everyone' } };

function renderWidget() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AskAgentWidget settings={{ askStay: true }} onSave={vi.fn()} />
    </QueryClientProvider>,
  );
}

async function send(text: string) {
  const box = await screen.findByPlaceholderText('Poproś Bug Triager o…');
  fireEvent.change(box, { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Wyślij do Bug Triager' }));
  await waitFor(() => expect(post).toHaveBeenCalledWith('/api/chat/channels/c1/messages', expect.anything()));
  return (post.mock.calls.find((c) => c[0] === '/api/chat/channels/c1/messages')![1] as { body: string }).body;
}

beforeEach(() => {
  get.mockResolvedValue({ agents: [AGENT] });
  post.mockImplementation(async (path: string) => {
    if (path === '/api/chat/dms') return { channel: { id: 'c1' } };
    if (path.endsWith('/conversations')) return { conversation: { id: 'cv1' } };
    return { message: { id: 'm1' } };
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('AskAgentWidget', () => {
  it('has no project picker of its own and sends the project from the app context', async () => {
    session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: PROJECTS[1] });
    renderWidget();
    await screen.findByRole('button', { name: 'Agent: Bug Triager. Zmień agenta' });
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByText('Bez projektu')).toBeNull();
    expect(screen.getByText(/w projekcie Projekt testowy/)).toBeTruthy();
    expect(await send('Sprawdź zgłoszenie')).toBe('Sprawdź zgłoszenie\n\n_Projekt: Projekt testowy_');
  });

  it('sends without a project when the context is „Wszystkie projekty”', async () => {
    session.mockReturnValue({ org: { id: 'org-1' }, projects: PROJECTS, project: null });
    renderWidget();
    expect(await send('Sprawdź zgłoszenie')).toBe('Sprawdź zgłoszenie');
    expect(screen.queryByText(/w projekcie/)).toBeNull();
  });
});
