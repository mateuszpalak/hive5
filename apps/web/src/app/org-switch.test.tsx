import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Me, OrgWithRole } from '@hive/contracts';
import { coreKeys } from '@/lib/query';
import { switchOrg } from './org-switch';

const acme = { id: 'org-1', name: 'Acme', slug: 'acme', role: 'owner' } as OrgWithRole;
const beta = { id: 'org-2', name: 'Beta', slug: 'beta', role: 'member' } as OrgWithRole;

const session = vi.hoisted(() => ({ orgs: [] as OrgWithRole[], setOrg: vi.fn() }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/lib/hooks', () => ({ usePresence: () => 'online' }));
vi.mock('./session', () => ({
  useSession: () => ({
    user: { id: 'me', name: 'Ala Smoke', email: 'ala@smoke.test', avatarUrl: null },
    org: session.orgs[0],
    orgs: session.orgs,
    setOrg: session.setOrg,
    settings: {},
    updateSettings: vi.fn(async () => {}),
  }),
}));

const { UserMenu } = await import('./UserMenu');

afterEach(() => {
  cleanup();
  session.setOrg.mockClear();
});

function openMenu() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <UserMenu collapsed={false} />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Ala Smoke/ }));
}

describe('organization in the account menu (PLQ-632)', () => {
  it('with one organization shows just its name', () => {
    session.orgs = [acme];
    openMenu();
    expect(screen.getByTestId('current-org').textContent).toBe('Acme');
    expect(screen.queryByRole('menuitem', { name: 'Acme' })).toBeNull();
  });

  it('with more lists every organization and switches to another one', () => {
    session.orgs = [acme, beta];
    openMenu();
    expect(screen.getByText('Organizacje')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Acme' }));
    expect(session.setOrg).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: /Ala Smoke/ }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Beta' }));
    expect(session.setOrg).toHaveBeenCalledWith('org-2');
  });
});

describe('switchOrg (PLQ-632)', () => {
  const me = { user: { id: 'me' }, orgs: [acme, beta], settings: { currentOrgId: 'org-1', currentProjectId: 'p1' } } as unknown as Me;

  function setup() {
    const qc = new QueryClient();
    qc.setQueryData(coreKeys.me, me);
    qc.setQueryData(coreKeys.projects('org-1'), { projects: [] });
    qc.setQueryData(['chat', 'messages', 'channel-1'], { messages: [] });
    const calls: string[] = [];
    const deps = {
      qc,
      setApiOrg: vi.fn((id: string) => void calls.push(`header:${id}`)),
      updateSettings: vi.fn(async () => void calls.push('save')),
      goHome: vi.fn(async () => void calls.push('home')),
    };
    return { qc, deps, calls };
  }

  it('goes home first, then drops the old org cache, names the new org and saves the choice', async () => {
    const { qc, deps, calls } = setup();
    await switchOrg('org-1', 'org-2', deps);
    expect(calls).toEqual(['home', 'header:org-2', 'save']);
    expect(deps.updateSettings).toHaveBeenCalledWith({ currentOrgId: 'org-2', currentProjectId: null });
    expect(qc.getQueryData(coreKeys.projects('org-1'))).toBeUndefined();
    expect(qc.getQueryData(['chat', 'messages', 'channel-1'])).toBeUndefined();
    expect(qc.getQueryData<Me>(coreKeys.me)?.settings).toMatchObject({ currentOrgId: 'org-2', currentProjectId: null });
  });

  it('does nothing for the current org', async () => {
    const { qc, deps, calls } = setup();
    await switchOrg('org-1', 'org-1', deps);
    expect(calls).toEqual([]);
    expect(qc.getQueryData(coreKeys.projects('org-1'))).toEqual({ projects: [] });
  });
});
