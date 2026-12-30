import { stopRuleResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { builtinStopRuleInfos, type AgentApproval, type AgentStopRule, type StopRulesListing } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
const del = vi.fn();
let admin = false;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/app/settings/header-actions')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a), delete: (...a: unknown[]) => del(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, projects: [{ id: 'p1', name: 'Sklep' }], hasRole: (r: string) => r === 'admin' && admin }),
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

import { ApprovalCard } from './ApprovalCard';
import { StopRulesPanel } from './stop-rules';

const stopped: AgentApproval = {
  id: 'ap1',
  runId: 'r1',
  agentId: 'ag1',
  orgId: 'o1',
  actingUserId: 'u1',
  kind: 'tool',
  title: 'Run command: git push --force origin main',
  detail: '',
  tool: 'Bash',
  input: { command: 'git push --force origin main' },
  status: 'pending',
  decidedBy: null,
  comment: null,
  createdAt: new Date().toISOString(),
  decidedAt: null,
  stopRule: { id: 'git_force_push', label: 'Forced push (git push --force)', description: 'Nadpisuje historię gałęzi na serwerze.', builtin: true },
};

const custom: AgentStopRule = {
  id: 'c1',
  orgId: 'o1',
  projectId: null,
  label: 'Czyszczenie Dockera',
  pattern: 'docker system prune',
  description: null,
  createdBy: 'u0',
  createdAt: new Date().toISOString(),
  createdByName: 'Ola',
  projectName: null,
};

let listing: StopRulesListing;

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  admin = false;
  listing = { builtin: builtinStopRuleInfos(), custom: [custom], canManage: false };
  get.mockImplementation(async (url: string) => {
    if (url === '/api/agents') return { agents: [{ id: 'ag1', name: 'Tester', ownerId: null, authorId: 'u1', avatar: null }] };
    if (url === '/api/agents/stop-rules') return listing;
    return { approvals: [] };
  });
  post.mockImplementation(async (_url: string, body: { label: string; pattern: string }) => ({ rule: { ...custom, id: 'c2', label: body.label, pattern: body.pattern } }));
  del.mockResolvedValue({ rule: custom });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('approval card of a stopped call', () => {
  it('names the stop rule, asks for press-and-hold and never offers „Zawsze pozwalaj”', () => {
    wrap(<ApprovalCard approval={stopped} />);
    expect(screen.getByText(/Reguła zatrzymania: Forced push/)).toBeTruthy();
    expect(screen.getByText(/zawsze czeka na człowieka/)).toBeTruthy();
    expect(screen.getByRole('button', { name: /Przytrzymaj, aby zatwierdzić|Reguła zatrzymania/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zatwierdź' })).toBeNull();
    expect(screen.queryByText('Zawsze pozwalaj na…')).toBeNull();
  });

  it('a stop on a low-risk-looking call still holds (custom rule)', () => {
    wrap(
      <ApprovalCard
        approval={{ ...stopped, title: 'docker system prune', input: { command: 'docker system prune' }, stopRule: { id: 'c1', label: 'Czyszczenie Dockera', description: 'x', builtin: false } }}
      />,
    );
    expect(screen.getByText('Reguła zatrzymania: Czyszczenie Dockera')).toBeTruthy();
    expect(screen.queryByText('Zawsze pozwalaj na…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zatwierdź' })).toBeNull();
  });
});

describe('Settings › Stop rules', () => {
  it('lists own rules first and built-in ones by name, each opening to its description; members only read', async () => {
    wrap(<StopRulesPanel />);
    const builtin = await screen.findByRole('list', { name: 'Wbudowane reguły zatrzymania' });
    expect(builtin.hasAttribute('data-list-group')).toBe(true);
    expect(within(builtin).getByText('Forced push (git push --force)')).toBeTruthy();
    const force = listing.builtin[0]!;
    expect(within(builtin).getAllByRole('button')).toHaveLength(listing.builtin.length);
    expect(within(builtin).queryByText(force.description)).toBeNull();
    fireEvent.click(within(builtin).getAllByRole('button')[0]!);
    expect(within(builtin).getByText(force.description)).toBeTruthy();
    expect(screen.getByText('Zawsze działają')).toBeTruthy();
    expect(screen.getByText('docker system prune').compareDocumentPosition(builtin) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.getByText('docker system prune')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Usuń regułę/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Dodaj regułę' })).toBeNull();
  });

  it('admins add (validated on the spot) and remove custom rules', async () => {
    admin = true;
    listing = { ...listing, canManage: true };
    wrap(<StopRulesPanel />);
    fireEvent.click(await screen.findByRole('button', { name: 'Dodaj regułę' }));
    const dialog = screen.getByRole('dialog', { name: 'Nowa reguła zatrzymania' });
    const form = within(dialog).getByRole('form', { name: 'Nowa reguła zatrzymania' });
    const submit = within(dialog).getByRole('button', { name: 'Dodaj regułę' });
    expect(submit.getAttribute('form')).toBe(form.id);
    fireEvent.change(within(form).getByLabelText('Polecenie'), { target: { value: 'docker prune && ls' } });
    fireEvent.change(within(form).getByLabelText('Nazwa'), { target: { value: 'Docker' } });
    fireEvent.submit(form);
    expect(await within(form).findByText(/without ;, &&, \|/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();

    fireEvent.change(within(form).getByLabelText('Polecenie'), { target: { value: 'gh repo delete' } });
    fireEvent.change(within(form).getByLabelText('Gdzie'), { target: { value: 'p1' } });
    fireEvent.submit(form);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/stop-rules', { label: 'Docker', pattern: 'gh repo delete', projectId: 'p1' }, stopRuleResponseSchema));

    fireEvent.click(screen.getByRole('button', { name: 'Usuń regułę Czyszczenie Dockera' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/agents/stop-rules/c1', stopRuleResponseSchema));
  });
});
