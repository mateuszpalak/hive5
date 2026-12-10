import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Project } from '@hive/contracts';

const h = vi.hoisted(() => ({
  role: 'admin',
  project: null as Project | null,
  projects: [] as Project[],
  archived: [] as Project[],
  get: vi.fn(),
  patch: vi.fn(),
  del: vi.fn(),
  setProject: vi.fn(),
}));

vi.mock('@/lib/api', () => ({ api: { get: h.get, patch: h.patch, delete: h.del }, ApiError: class extends Error {} }));
vi.mock('@/lib/hooks', () => ({ useWsStatus: () => 'open', useWsEvent: () => {}, usePresence: () => 'online' }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>, useNavigate: () => vi.fn() }));
vi.mock('./modules', () => ({ sidebarSections: [] }));
vi.mock('./TopNav', () => ({ mainNavItems: () => [], footerNavItems: () => [] }));
vi.mock('./SidebarFilters', () => ({ SIDEBAR_PANEL_ID: 'p', SidebarFilters: () => null, sidebarTabId: () => 't' }));
vi.mock('@/lib/ws', () => ({ ws: { on: () => () => {}, stop: vi.fn() } }));
vi.mock('@/lib/auth', () => ({ logout: vi.fn(async () => {}) }));
vi.mock('@/lib/theme', () => ({ useTheme: () => ['system', vi.fn()] }));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me' },
    org: { id: 'org-1', name: 'Acme', role: h.role },
    orgs: [{ id: 'org-1', name: 'Acme', role: h.role }],
    projects: h.projects,
    project: h.project,
    setOrg: vi.fn(),
    setProject: h.setProject,
    hasRole: (r: string) => r === 'member' || h.role === 'admin',
  }),
}));

import { setLocalePreference } from '@/lib/i18n';
import { OrgProjectSwitcher } from './Sidebar';
import { ArchivedProjects, deleteConfirmed } from './ProjectLifecycle';

const project = (id: string, name: string, archivedAt: string | null = null): Project => ({
  id,
  orgId: 'org-1',
  name,
  slug: name.toLowerCase().replace(/\s+/g, '-'),
  description: '',
  settings: {},
  createdAt: '2026-12-01T10:00:00.000Z',
  archivedAt,
});

function renderWithQuery(ui: React.ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

describe('PLQ-631 (D89): archive and delete a project', () => {
  beforeEach(() => {
    setLocalePreference('en');
    h.role = 'admin';
    const shop = project('p1', 'Online shop');
    h.projects = [shop];
    h.project = shop;
    h.archived = [project('p2', 'Old site', '2026-12-05T09:00:00.000Z')];
    h.get.mockImplementation(async () => ({ projects: [...h.projects, ...h.archived] }));
    h.patch.mockReset();
    h.patch.mockImplementation(async (_url: string, body: { archived: boolean }) => ({ project: { ...h.archived[0]!, archivedAt: body.archived ? 'now' : null } }));
    h.del.mockReset();
    h.del.mockResolvedValue({ ok: true });
  });
  afterEach(() => {
    cleanup();
    setLocalePreference('pl');
  });

  const openProjectMenu = () => fireEvent.click(screen.getByRole('button', { name: /Project: Online shop/ }));

  it('the project picker offers "Archive" to admins and archives after a confirmation', async () => {
    h.patch.mockResolvedValue({ project: { ...h.projects[0]!, archivedAt: 'now' } });
    renderWithQuery(<OrgProjectSwitcher variant="bar" />);
    openProjectMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Archive “Online shop”…' }));
    expect(h.patch).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('dialog', { name: 'Archive project “Online shop”?' });
    expect(dialog.textContent).toContain('Settings > Projects > Archived');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Archive' }));
    await waitFor(() => expect(h.patch).toHaveBeenCalledWith('/api/projects/p1', { archived: true }, expect.anything()));
  });

  it('members get no "Archive" in the project picker, nor without a current project', () => {
    h.role = 'member';
    renderWithQuery(<OrgProjectSwitcher variant="bar" />);
    openProjectMenu();
    expect(screen.queryByRole('menuitem', { name: /Archive/ })).toBeNull();
    cleanup();
    h.role = 'admin';
    h.project = null;
    renderWithQuery(<OrgProjectSwitcher variant="bar" />);
    fireEvent.click(screen.getByRole('button', { name: /Project: All projects/ }));
    expect(screen.queryByRole('menuitem', { name: /Archive/ })).toBeNull();
  });

  it('Settings → Projects → Archived lists only archived projects, with Restore', async () => {
    renderWithQuery(<ArchivedProjects orgId="org-1" />);
    const row = (await screen.findByText('Old site')).closest('li') ?? document.body;
    expect(screen.queryByText('Online shop')).toBeNull();
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: 'Restore' }));
    await waitFor(() => expect(h.patch).toHaveBeenCalledWith('/api/projects/p2', { archived: false }, expect.anything()));
  });

  it('shows nothing while no project is archived', async () => {
    h.archived = [];
    const { container } = renderWithQuery(<ArchivedProjects orgId="org-1" />);
    await waitFor(() => expect(h.get).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });

  it('deletes only after the exact project name is typed', async () => {
    renderWithQuery(<ArchivedProjects orgId="org-1" />);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete project “Old site” for good?' });
    const submit = within(dialog).getByRole('button', { name: 'Delete project' });
    expect(dialog.textContent).toContain('Usage and cost stay');
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    const input = within(dialog).getByLabelText(/Type the project name to confirm/);
    fireEvent.change(input, { target: { value: 'old site' } });
    expect((submit as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: 'Old site' } });
    expect((submit as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(h.del).toHaveBeenCalledWith('/api/projects/p2'));
  });

  it('deleteConfirmed: exact name, surrounding spaces ignored', () => {
    const p = project('x', 'Web App');
    expect(deleteConfirmed(p, 'Web App')).toBe(true);
    expect(deleteConfirmed(p, '  Web App ')).toBe(true);
    expect(deleteConfirmed(p, 'web app')).toBe(false);
    expect(deleteConfirmed(p, '')).toBe(false);
  });
});
