import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ role: 'admin', get: vi.fn(), post: vi.fn(), patch: vi.fn(), setProject: vi.fn(), navigate: vi.fn(), linearOn: true, repos: [] as object[] }));

vi.mock('@/lib/api', () => ({ api: { get: h.get, post: h.post, patch: h.patch }, ApiError: class extends Error {} }));
vi.mock('@/lib/hooks', () => ({ useWsEvent: () => {} }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => h.navigate, Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('../session', () => ({
  useSession: () => ({ org: { id: 'o1', role: h.role }, setProject: h.setProject, hasRole: (r: string) => r === 'member' || h.role === 'admin' }),
}));

import { setLocalePreference } from '@/lib/i18n';
import { registerModuleSlots } from '@/lib/slots';
import { CreateProjectDialog } from '../CreateProjectDialog';

const PROJECT = { id: 'p1', orgId: 'o1', name: 'Shop', slug: 'shop', description: '', settings: {}, createdAt: '', archivedAt: null };
const onClose = vi.fn();

function Host() {
  const [open, setOpen] = useState(true);
  return (
    <>
      <button onClick={() => setOpen(true)}>reopen</button>
      <CreateProjectDialog
        open={open}
        onClose={() => {
          onClose();
          setOpen(false);
        }}
      />
    </>
  );
}

const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <Host />
    </QueryClientProvider>,
  );
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const title = (name: string) => screen.findByRole('heading', { level: 3, name });
const createShop = async () => {
  type('Name', 'Shop');
  click('Create project');
  await title(h.role === 'admin' ? 'Where is the code?' : 'How much can agents decide on their own?');
};

beforeEach(() => {
  setLocalePreference('en');
  vi.clearAllMocks();
  h.role = 'admin';
  h.linearOn = true;
  h.repos = [];
  registerModuleSlots([{ id: 'agents', slots: { 'project.autonomy': [{ id: 'a', order: 1, component: ({ projectId }) => <p>levels of {projectId}</p> }] } }]);
  h.get.mockImplementation(async (url: string) =>
    url === '/api/automations/integrations'
      ? { integrations: [{ slug: 'linear', available: true, configured: true, enabled: h.linearOn }] }
      : url === '/api/tasks/linear/projects'
        ? { projects: [{ id: 'lp-web', name: 'Website', closed: false }], problem: null, message: null }
        : url.endsWith('/repos')
          ? { repos: h.repos }
          : { projects: [] },
  );
  h.post.mockImplementation(async (url: string, body: { source?: string }) => {
    if (url === '/api/projects') return { project: PROJECT };
    h.repos = [{ id: 'r1', name: 'web', slug: 'web', role: 'other', description: '', sourceKind: 'github', source: body.source, primary: true }];
    return { repos: h.repos };
  });
  h.patch.mockImplementation(async (_url: string, body: { name?: string; settings?: object }) => ({ project: { ...PROJECT, ...body } }));
});
afterEach(() => {
  cleanup();
  registerModuleSlots([]);
});

describe('new project wizard (PLQ-950, D210)', () => {
  it('needs only a name: every later step can be passed without a change', async () => {
    show();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Create project' }).disabled).toBe(true);
    await createShop();
    expect(h.post).toHaveBeenCalledWith('/api/projects', { name: 'Shop', description: '' }, expect.anything());
    expect(h.setProject).toHaveBeenCalledWith('p1');
    click('Skip');
    await title('Where do tasks and errors come from?');
    click('Skip');
    await title('How much can agents decide on their own?');
    expect(screen.getByText('levels of p1')).toBeTruthy();
    click('Next');
    await title('Shop is ready');
    expect(screen.getAllByText('Not set')).toHaveLength(3);
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.patch).not.toHaveBeenCalled();
    click(/Create the first task/);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/tasks' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('saves the repository and the integrations, each with its own step', async () => {
    show();
    await createShop();
    type('GitHub repository', 'acme/web');
    click('Add repository');
    await title('Where do tasks and errors come from?');
    expect(h.post).toHaveBeenLastCalledWith('/api/projects/p1/repos', { name: 'web', role: 'other', description: '', sourceKind: 'github', source: 'acme/web' }, expect.anything());
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Website' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Issues without a project' }));
    type('Sentry: project (slug)', 'not a slug');
    click('Next');
    expect(await screen.findByText('Letters, digits, hyphens and underscores')).toBeTruthy();
    expect(h.patch).not.toHaveBeenCalled();
    type('Sentry: project (slug)', 'backend');
    click('Next');
    await title('How much can agents decide on their own?');
    expect(h.patch).toHaveBeenCalledWith('/api/projects/p1', { settings: { sentryProject: 'backend', linearProjectIds: ['lp-web', 'none'] } }, expect.anything());
    click('Next');
    await title('Shop is ready');
    expect(screen.getByText('acme/web')).toBeTruthy();
    expect(screen.queryByText('Not set')).toBeNull();
  });

  it('a failed step says that the project exists, and a retry does not create a second one', async () => {
    show();
    await createShop();
    h.post.mockRejectedValueOnce(new Error('server is away'));
    type('GitHub repository', 'acme/web');
    click('Add repository');
    expect((await screen.findByRole('alert')).textContent).toContain('The project Shop exists');
    expect(screen.getByRole('alert').textContent).toContain('server is away');
    expect(screen.getByLabelText<HTMLInputElement>('GitHub repository').value).toBe('acme/web');
    click('Add repository');
    await title('Where do tasks and errors come from?');
    expect(h.post.mock.calls.filter(([url]) => url === '/api/projects')).toHaveLength(1);
  });

  it('a failed create stays on the first step with the typed name', async () => {
    show();
    h.post.mockRejectedValueOnce(new Error('taken'));
    type('Name', 'Shop');
    click('Create project');
    expect((await screen.findByRole('alert')).textContent).toContain('The project was not created.');
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Shop');
  });

  it('going back changes the created project instead of creating another', async () => {
    show();
    await createShop();
    click('Back');
    await title('Name the project');
    type('Name', 'Shop 2');
    click('Next');
    await title('Where is the code?');
    expect(h.patch).toHaveBeenCalledWith('/api/projects/p1', { name: 'Shop 2' }, expect.anything());
    expect(h.post).toHaveBeenCalledTimes(1);
  });

  it('closing with unsaved text asks first, keeps the project, and the next opening starts fresh', async () => {
    show();
    await createShop();
    type('GitHub repository', 'acme/web');
    click(/^Close/);
    expect(await screen.findByText(/The project Shop stays/)).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    click('Discard changes');
    expect(onClose).toHaveBeenCalledTimes(1);
    click('reopen');
    await title('Name the project');
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('');
  });

  it('a member gets only the name, their own autonomy and the end', async () => {
    h.role = 'member';
    show();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(['1Project', '2Autonomy', '3Done']);
    await createShop();
    click('Back');
    await title('Name the project');
    expect(screen.getByLabelText<HTMLInputElement>('Name').disabled).toBe(true);
    click('Next');
    await title('How much can agents decide on their own?');
    click('Next');
    await title('Shop is ready');
    expect(screen.queryByText('Open Settings > Projects')).toBeNull();
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.get.mock.calls.some(([url]) => url === '/api/automations/integrations')).toBe(false);
  });

  it('says which integration is not connected and leads to Settings', async () => {
    h.linearOn = false;
    show();
    await createShop();
    click('Skip');
    const linear = await screen.findByRole('region', { name: 'Linear' });
    await waitFor(() => expect(linear.textContent).toContain('Not connected'));
    fireEvent.click(linear.querySelector('button')!);
    expect(h.navigate).toHaveBeenCalledWith({ to: '/settings', search: { tab: 'automations-integrations' } });
  });
});
