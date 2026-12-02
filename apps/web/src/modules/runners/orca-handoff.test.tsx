import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { OrcaHandoff, OrcaHandoffOptions, OrcaHandoffsResponse } from '@hive/contracts';

/** PLQ-546 (D54): "Open in Orca" on a task: gated by the feature, the billing note, the dialog and its request (tests run in Polish). */

const h = vi.hoisted(() => {
  const state = { orca: true, capability: true as boolean | null };
  const features = () => [{ id: 'orca', name: 'Orca integration', description: '', platforms: ['web', 'desktop'], default: false, orgEnabled: true, userEnabled: state.orca, enabled: state.orca }];
  const isFeatureOn = (list: { id: string; enabled: boolean }[], id: string) => list.find((f) => f.id === id)?.enabled ?? false;
  return { state, features, isFeatureOn, get: vi.fn(), post: vi.fn(), del: vi.fn(), success: vi.fn() };
});
const { get, post } = h;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => h.get(...a), post: (...a: unknown[]) => h.post(...a), delete: (...a: unknown[]) => h.del(...a) },
  useSession: () => ({ org: { id: 'org-1' }, user: { id: 'u1' } }),
  useWsEvent: vi.fn(),
  useServerCapability: (id: string) => (id === 'orca-handoff' ? h.state.capability : true),
  useFeatures: () => ({ features: h.features(), isLoading: false }),
  useFeature: (id: string) => h.isFeatureOn(h.features(), id),
}));
vi.mock('@/ui', async () => ({
  ...(await vi.importActual<object>('@/ui')),
  toast: { success: (...a: unknown[]) => h.success(...a), error: vi.fn() },
}));

import { OrcaHandoffPanel, handoffChip, preferredRepo } from './OrcaHandoffPanel';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

const handoff: OrcaHandoff = {
  id: 'h1',
  taskId: 't1',
  deviceId: 'd1',
  deviceName: 'Laptop',
  userId: 'u1',
  agent: 'claude',
  repoName: 'shop',
  worktreeName: 'web-1-fix-the-login',
  branch: 'web-1-fix-the-login',
  worktreePath: '/home/ala/orca/workspaces/shop/web-1-fix-the-login',
  linearIssue: 'PLQ-546',
  status: 'open',
  agentState: 'working',
  commentId: null,
  createdAt: '2026-12-02T10:00:00.000Z',
  returnedAt: null,
};

const listed = (over: Partial<OrcaHandoffsResponse> = {}): OrcaHandoffsResponse => ({
  enabled: true,
  handoffs: [handoff],
  devices: [{ id: 'd1', name: 'Laptop', online: true, supported: true }],
  draft: { name: 'WEB-1 Fix the login', prompt: 'WEB-1: Fix the login', linearIssue: 'PLQ-546', githubRepo: 'acme/shop' },
  ...over,
});

const options: OrcaHandoffOptions = {
  repos: [
    { id: 'r0', name: 'notes', path: '/home/ala/notes', remote: null },
    { id: 'r1', name: 'shop', path: '/home/ala/src/shop', remote: 'github.com/Acme/shop' },
  ],
  agents: [
    { id: 'codex', name: 'Codex', default: false },
    { id: 'claude', name: 'Claude', default: true },
  ],
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  h.state.orca = true;
  h.state.capability = true;
});

describe('Orca handoff panel', () => {
  it('shows nothing while the experimental feature is off or the server is older', async () => {
    h.state.orca = false;
    const { container } = wrap(<OrcaHandoffPanel taskId="t1" projectId="p1" />);
    expect(container.innerHTML).toBe('');
    h.state.orca = true;
    h.state.capability = false;
    cleanup();
    const again = wrap(<OrcaHandoffPanel taskId="t1" projectId="p1" />);
    expect(again.container.innerHTML).toBe('');
    expect(get).not.toHaveBeenCalled();
  });

  it('lists handoffs with a chip and says the agent runs outside Hive5 billing', async () => {
    get.mockResolvedValue(listed());
    wrap(<OrcaHandoffPanel taskId="t1" projectId="p1" />);
    expect(await screen.findByText('web-1-fix-the-login')).toBeTruthy();
    expect(screen.getByText('W Orca')).toBeTruthy();
    expect(screen.getByText('claude w shop na Laptop')).toBeTruthy();
    expect(screen.getByText(/Poza rozliczeniem Hive5/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Przestań czekać' })).toBeTruthy();
  });

  it('opens the dialog, preselects the repository and agent, and hands the task over', async () => {
    get.mockImplementation(async (url: string) => (url.includes('/options') ? options : listed({ handoffs: [] })));
    post.mockResolvedValue({ handoff });
    wrap(<OrcaHandoffPanel taskId="t1" projectId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Otwórz w Orca' }));
    expect(await screen.findByText('Poza rozliczeniem Hive5')).toBeTruthy();
    await waitFor(() => expect((screen.getByLabelText('Repozytorium w Orca') as HTMLSelectElement).value).toBe('r1'));
    expect((screen.getByLabelText('Agent') as HTMLSelectElement).value).toBe('claude');
    expect((screen.getByLabelText('Polecenie') as HTMLTextAreaElement).value).toBe('WEB-1: Fix the login');
    fireEvent.click(screen.getByRole('switch', { name: 'Powiąż zgłoszenie Linear PLQ-546' }));
    const submit = screen.getAllByRole('button', { name: 'Otwórz w Orca' }).at(-1)!;
    fireEvent.click(submit);
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post).toHaveBeenCalledWith('/api/runners/orca/handoffs', {
      taskId: 't1',
      deviceId: 'd1',
      repoId: 'r1',
      repoName: 'shop',
      agent: 'claude',
      prompt: 'WEB-1: Fix the login',
      linkLinear: false,
      outsideBilling: true,
    });
    expect(h.success).toHaveBeenCalledWith('Otwarto w Orca: web-1-fix-the-login');
  });

  it('makes the person choose the repository when the task names none Orca has', async () => {
    get.mockImplementation(async (url: string) => (url.includes('/options') ? options : listed({ handoffs: [], draft: { name: 'WEB-1 x', prompt: 'p', linearIssue: null, githubRepo: null } })));
    wrap(<OrcaHandoffPanel taskId="t1" projectId="p1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Otwórz w Orca' }));
    const repo = (await screen.findByLabelText('Repozytorium w Orca')) as HTMLSelectElement;
    await waitFor(() => expect(screen.getByText('Wybierz repozytorium')).toBeTruthy());
    expect(repo.value).toBe('');
    const submit = screen.getAllByRole('button', { name: 'Otwórz w Orca' }).at(-1) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(screen.queryByRole('switch')).toBeNull();
    fireEvent.change(repo, { target: { value: 'r0' } });
    expect(submit.disabled).toBe(false);
  });

  it('cannot open without an online device that supports it', async () => {
    get.mockResolvedValue(listed({ handoffs: [], devices: [{ id: 'd1', name: 'Old laptop', online: true, supported: false }] }));
    wrap(<OrcaHandoffPanel taskId="t1" projectId="p1" />);
    const button = await screen.findByRole('button', { name: 'Otwórz w Orca' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Zaktualizuj aplikację Hive5 na Old laptop, aby przekazywać zadania do Orca.')).toBeTruthy();
  });
});

describe('helpers', () => {
  it('uses amber only when the agent waits for the person', () => {
    expect(handoffChip({ status: 'open', agentState: 'blocked' }).tone).toBe('waiting');
    expect(handoffChip({ status: 'open', agentState: 'working' }).tone).toBe('info');
    expect(handoffChip({ status: 'returned', agentState: 'done' }).tone).toBe('success');
    expect(handoffChip({ status: 'dismissed', agentState: null }).tone).toBe('neutral');
  });

  it('preselects the Orca repository of the task or the only one, never a guess', () => {
    expect(preferredRepo(options.repos, 'acme/shop')).toBe('r1');
    expect(preferredRepo(options.repos, 'acme/other')).toBe('');
    expect(preferredRepo(options.repos, null)).toBe('');
    expect(preferredRepo([options.repos[0]!], null)).toBe('r0');
    expect(preferredRepo([], null)).toBe('');
  });
});
