import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useEffect } from 'react';
import type { OnboardingStepSlotProps } from '@/module-api';
import { setLocalePreference } from '@/lib/i18n';

const push = vi.fn();
const setProject = vi.fn();
const updateSettings = vi.fn(async (_patch: Record<string, unknown>) => {});
const post = vi.fn(async (_url: string, _body?: unknown): Promise<unknown> => ({ project: { id: 'p-new', name: 'Shop' } }));
let session: {
  role: 'member' | 'admin' | 'owner';
  projects: { id: string; name: string; description: string }[];
  project: { id: string; name: string } | null;
  settings: Record<string, unknown>;
  projectsReady: boolean;
};
let facts: { devices: unknown[]; agents: { id: string; name: string }[]; members: number };

vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push } }) }));
vi.mock('../session', () => ({
  useSession: () => ({
    org: { id: 'org-1', name: 'Acme', role: session.role },
    user: { id: 'u-1', name: 'Ola Nowak', email: 'ola@example.com', avatarUrl: null },
    projects: session.projects,
    project: session.project,
    projectsReady: session.projectsReady,
    settings: session.settings,
    setProject,
    updateSettings,
    hasRole: () => true,
  }),
}));
vi.mock('@/lib/api', () => ({
  api: {
    get: async (url: string) => {
      if (url === '/api/runners/devices') return { devices: facts.devices };
      if (url === '/api/agents') return { agents: facts.agents };
      if (url.endsWith('/members')) return { members: Array.from({ length: facts.members }, (_, i) => ({ user: { id: `m${i}` } })) };
      if (url.endsWith('/invites')) return { invites: [] };
      if (url === '/api/agents/providers') return { providers: [{ id: 'claude', available: true, installed: true }] };
      if (url === '/api/agents/providers/claude/status') return { status: { connected: false } };
      throw new Error(`unexpected GET ${url}`);
    },
    post: (url: string, body?: unknown) => post(url, body),
    patch: async () => ({ user: { id: 'u-1', name: 'Ola Nowak' } }),
  },
}));

/** a module's step: ready once its button is clicked, like a paired device */
function FakeDeviceStep({ formId, onStatus, next }: OnboardingStepSlotProps) {
  useEffect(() => onStatus({ ready: false }), [onStatus]);
  return (
    <form id={formId} onSubmit={(e) => (e.preventDefault(), next())}>
      <p>fake device step</p>
      <button type="button" onClick={() => onStatus({ ready: true })}>
        pair
      </button>
    </form>
  );
}

const { registerModuleSlots } = await import('@/lib/slots');
registerModuleSlots([{ id: 'runners', slots: { 'onboarding.device': [{ id: 'device', order: 10, component: FakeDeviceStep }] } } as never]);
// PLQ-635: devices, the Claude account and the agents are read by the modules that own them
const { registerModuleContributions } = await import('@/lib/provides');
const { runnersOnboardingFacts } = await import('../../modules/runners/provides');
const { agentsOnboardingFacts } = await import('../../modules/agents/provides');
registerModuleContributions([
  { id: 'agents', onboardingFacts: agentsOnboardingFacts },
  { id: 'runners', onboardingFacts: runnersOnboardingFacts },
]);
const { OnboardingPage } = await import('./OnboardingPage');
const { OnboardingGate } = await import('./OnboardingGate');

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const step = () => screen.getByTestId('onboarding').getAttribute('data-step');
const primary = () => document.querySelector<HTMLButtonElement>('footer button[type="submit"]')!;
/** Continue is enabled by the step's own effect: wait for it, like a person would */
async function clickPrimary() {
  await waitFor(() => expect(primary().disabled).toBe(false));
  fireEvent.click(primary());
}

beforeEach(() => {
  setLocalePreference('en');
  session = { role: 'member', projects: [], project: null, settings: {}, projectsReady: true };
  facts = { devices: [], agents: [], members: 1 };
  push.mockReset();
  setProject.mockReset();
  updateSettings.mockClear();
  post.mockClear();
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('first-run onboarding (D76)', () => {
  it('an invited member picks a project, may skip the device, and finishes with the skips recorded', async () => {
    session.projects = [
      { id: 'p-1', name: 'Online shop', description: '' },
      { id: 'p-2', name: 'Mobile app', description: '' },
    ];
    facts.agents = [{ id: 'a-1', name: 'Bug Triager' }];
    wrap(<OnboardingPage mode="flow" />);
    await waitFor(() => expect(step()).toBe('welcome'));
    await clickPrimary();
    await waitFor(() => expect(step()).toBe('project'));

    // the project step cannot be skipped, and Continue waits for a choice
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Finish later' })).toBeNull();
    expect(primary().disabled).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: /Mobile app/ }));
    expect(primary().textContent).toBe('Use Mobile app');
    await clickPrimary();
    expect(setProject).toHaveBeenCalledWith('p-2');

    // the device step comes from the runners module's slot; the org already has agents, members do not invite
    await waitFor(() => expect(step()).toBe('device'));
    expect(screen.getByText('fake device step')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }));
    await waitFor(() => expect(step()).toBe('done'));
    expect(screen.getByText('Later: Device')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Go to the Dashboard' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/dashboard'));
    const patch = updateSettings.mock.calls.at(-1)![0] as { onboardingFlow: { completedAt: string; skipped: string[]; version: number } };
    expect(patch.onboardingFlow.skipped).toEqual(['device']);
    expect(patch.onboardingFlow.version).toBe(1);
    expect(Number.isFinite(Date.parse(patch.onboardingFlow.completedAt))).toBe(true);
  });

  it('a new admin in a fresh org creates the project with a repository, then can invite the team', async () => {
    session.role = 'owner';
    facts.devices = [{ id: 'd-1', ownerId: 'u-1', revokedAt: null }];
    wrap(<OnboardingPage mode="flow" />);
    await waitFor(() => expect(step()).toBe('welcome'));
    await clickPrimary();
    await waitFor(() => expect(step()).toBe('project'));
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Shop' } });
    fireEvent.change(screen.getByLabelText('Repository (optional)'), { target: { value: 'not a repo' } });
    expect(primary().disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Repository (optional)'), { target: { value: 'acme/shop' } });
    expect(primary().textContent).toBe('Create project');
    await clickPrimary();
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/projects', { name: 'Shop', settings: { githubRepo: 'acme/shop' } }));
    expect(setProject).toHaveBeenCalledWith('p-new');
    // a device of my own already exists: the device step is left out; no agents module here, so the team step is next
    await waitFor(() => expect(step()).toBe('team'));
    expect(screen.getAllByRole('button', { name: 'Finish later' }).length).toBeGreaterThan(0);
  });

  it('only the project step when the org has no project left', async () => {
    wrap(<OnboardingPage mode="project" />);
    expect(step()).toBe('project');
    expect(screen.getByText('Create a project to keep working')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Back/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Skip for now' })).toBeNull();
  });

  it('a member creates a project without a repository field', async () => {
    wrap(<OnboardingPage mode="project" />);
    expect(screen.queryByLabelText('Repository (optional)')).toBeNull();
    fireEvent.change(screen.getByLabelText('Project name'), { target: { value: 'Mine' } });
    await clickPrimary();
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/projects', { name: 'Mine' }));
  });
});

describe('onboarding gate (D76)', () => {
  it('shows the app to a person who finished the flow and has a project', () => {
    session.settings = { onboardingFlow: { version: 1, completedAt: '2026-12-05T10:00:00.000Z', existing: true } };
    session.projects = [{ id: 'p-1', name: 'Online shop', description: '' }];
    wrap(
      <OnboardingGate>
        <p>the app</p>
      </OnboardingGate>,
    );
    expect(screen.getByText('the app')).toBeTruthy();
    expect(screen.queryByTestId('onboarding')).toBeNull();
  });

  it('shows the flow to a new person and the project step to anyone without a project', async () => {
    const view = wrap(
      <OnboardingGate>
        <p>the app</p>
      </OnboardingGate>,
    );
    await waitFor(() => expect(step()).toBe('welcome'));
    view.unmount();
    session.settings = { onboardingFlow: { version: 1, completedAt: '2026-12-05T10:00:00.000Z' } };
    wrap(
      <OnboardingGate>
        <p>the app</p>
      </OnboardingGate>,
    );
    expect(step()).toBe('project');
    expect(screen.queryByText('the app')).toBeNull();
  });
});
