import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Project } from '@hive/contracts';

const h = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), guard: vi.fn() }));

vi.mock('@/lib/api', () => ({ api: { get: h.get, patch: h.patch }, ApiError: class extends Error {} }));
vi.mock('@/lib/hooks', () => ({ useWsEvent: () => {} }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a> }));
vi.mock('./leave-guard', () => ({ useLeaveGuard: (dirty: boolean) => (h.guard(dirty), { allowLeave: () => {}, dialog: null }) }));
vi.mock('./session', () => ({ useSession: () => ({ org: { id: 'o1' } }) }));

import { setLocalePreference } from '@/lib/i18n';
import { registerModuleSlots } from '@/lib/slots';
import { EditProjectDialog } from './EditProjectDialog';
import { useUnsavedPart } from './unsaved-parts';

const PROJECT: Project = { id: 'p1', orgId: 'o1', name: 'Shop', slug: 'shop', description: '', settings: {}, createdAt: '', archivedAt: null };
const onClose = vi.fn();

function EnvironmentForm() {
  const [value, setValue] = useState('');
  useUnsavedPart(value !== '');
  return <input aria-label="setup command" value={value} onChange={(e) => setValue(e.target.value)} />;
}

const tab = (name: RegExp) => screen.getByRole('tab', { name });
const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  setLocalePreference('en');
  vi.clearAllMocks();
  registerModuleSlots([
    { id: 'runners', slots: { 'project.settings.repositories': [{ id: 'e', order: 1, component: EnvironmentForm }] } },
    { id: 'agents', slots: { 'project.settings': [{ id: 'a', order: 1, component: () => <p>agent levels</p> }] } },
  ]);
  h.get.mockImplementation(async (url: string) => (url.endsWith('/repos') ? { repos: [] } : { integrations: [] }));
  h.patch.mockImplementation(async (_url: string, body: object) => ({ project: { ...PROJECT, ...body } }));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EditProjectDialog project={PROJECT} onClose={onClose} />
    </QueryClientProvider>,
  );
});
afterEach(() => {
  cleanup();
  registerModuleSlots([]);
});

describe('project settings in tabs (PLQ-950, D210)', () => {
  it('shows one part at a time and keeps Archive in every tab', () => {
    expect(screen.getAllByRole('tab').map((x) => x.textContent)).toEqual(['General', 'Repositories', 'Integrations', 'Agents']);
    expect(screen.queryByText('agent levels')).toBeNull();
    fireEvent.click(tab(/Agents/));
    expect(screen.getByRole('tabpanel').textContent).toBe('agent levels');
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy();
  });

  it('keeps changes of another tab, marks it, and saves all of them together', async () => {
    type('Name', 'Shop 2');
    fireEvent.click(tab(/Integrations/));
    expect(tab(/General/).textContent).toContain('unsaved changes');
    type('Sentry: project (slug)', 'backend');
    click('Save');
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(h.patch).toHaveBeenCalledWith('/api/projects/p1', { name: 'Shop 2', settings: { sentryProject: 'backend' } }, expect.anything());
  });

  it('an error opens its tab and marks it', () => {
    fireEvent.click(tab(/Integrations/));
    type('Sentry: project (slug)', 'not a slug');
    fireEvent.click(tab(/Agents/));
    click('Save');
    expect(tab(/Integrations/).getAttribute('aria-selected')).toBe('true');
    expect(tab(/Integrations/).textContent).toContain('needs fixing');
    expect(screen.getByText('Letters, digits, hyphens and underscores')).toBeTruthy();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it('asks before closing or leaving with unsaved changes, and names the tabs', () => {
    expect(h.guard).toHaveBeenLastCalledWith(false);
    type('Name', 'Shop 2');
    expect(h.guard).toHaveBeenLastCalledWith(true);
    fireEvent.click(tab(/Agents/));
    click('Cancel');
    expect(screen.getByText('Unsaved changes in: General. They will be lost.')).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    click('Discard changes');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('a form of a module that is still open keeps the dialog open after Save', async () => {
    type('Name', 'Shop 2');
    fireEvent.click(tab(/Repositories/));
    type('setup command', 'npm ci');
    fireEvent.click(tab(/General/));
    expect(tab(/Repositories/).textContent).toContain('unsaved changes');
    click('Save');
    expect(await screen.findByText(/A form in the tab Repositories still has unsaved changes/)).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>('setup command').value).toBe('npm ci');
    expect(onClose).not.toHaveBeenCalled();
  });
});
