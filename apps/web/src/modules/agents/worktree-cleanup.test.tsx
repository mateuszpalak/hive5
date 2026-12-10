import { worktreeCleanupResponseSchema, worktreeCleanupSettingsResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { WorktreeCleanup, WorktreeCleanupListing } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
const put = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, projects: [] }),
  useServerCapability: () => true,
}));

import { WorktreeCleanupPanel } from './worktree-cleanup';

const pending: WorktreeCleanup = {
  id: 'c1',
  orgId: 'o1',
  taskId: 't1',
  taskTitle: 'Fix the cart',
  projectId: 'p1',
  projectName: 'Shop',
  branch: 'hive/task-7',
  repo: 'acme/shop',
  pullNumber: 42,
  pullUrl: 'https://github.com/acme/shop/pull/42',
  status: 'pending',
  blockers: ['dirty'],
  automatic: false,
  error: null,
  decidedBy: null,
  decidedByName: null,
  decidedAt: null,
  createdAt: new Date().toISOString(),
  canDecide: true,
};

let listing: WorktreeCleanupListing;

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  listing = { onMerge: 'ask', canManage: false, cleanups: [pending] };
  get.mockImplementation(async () => listing);
  post.mockImplementation(async (url: string) => ({ cleanup: { ...pending, status: url.endsWith('/remove') ? 'removed' : 'kept', canDecide: false } }));
  put.mockImplementation(async (_url: string, body: { onMerge: string }) => body);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Settings > Agent worktrees', () => {
  it('shows a pending worktree with its reason and removes it on request', async () => {
    wrap(<WorktreeCleanupPanel />);
    expect(await screen.findByText('hive/task-7')).toBeTruthy();
    expect(screen.getByText('Czeka na decyzję')).toBeTruthy();
    expect(screen.getByText('Niezapisane zmiany w plikach')).toBeTruthy();
    expect((screen.getByRole('combobox') as HTMLSelectElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Usuń worktree hive/task-7' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/worktree-cleanups/c1/remove', {}, worktreeCleanupResponseSchema));
  });

  it('lets an admin change the on-merge setting', async () => {
    listing = { onMerge: 'ask', canManage: true, cleanups: [] };
    wrap(<WorktreeCleanupPanel />);
    expect(await screen.findByText(/Na razie nic/)).toBeTruthy();
    const select = screen.getByRole('combobox') as HTMLSelectElement;
    expect(select.disabled).toBe(false);
    fireEvent.change(select, { target: { value: 'auto' } });
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/worktree-cleanups/settings', { onMerge: 'auto' }, worktreeCleanupSettingsResponseSchema));
  });
});
