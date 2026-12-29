import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setLocalePreference } from '@/lib/i18n';
import type { Draft } from './logic';
import type { AutomationDef, AutomationInput, AutomationOptions } from './types';

const AGENT = '00000000-0000-4000-8000-0000000000a1';
const WORKFLOW = '00000000-0000-4000-8000-0000000000b1';
const PROJECT = '00000000-0000-4000-8000-0000000000c1';

const options = {
  agents: [{ id: AGENT, name: 'Bee', slug: 'bee', avatar: null, role: '' }],
  workflows: [{ id: WORKFLOW, name: 'Bugfix', slug: 'bugfix', projectId: null, needsTask: false }],
  channels: [],
  members: [
    { id: 'u1', name: 'Ala', email: 'ala@example.test', avatarUrl: null, role: 'admin' },
    { id: 'u2', name: 'Olek', email: 'olek@example.test', avatarUrl: null, role: 'member' },
  ],
  apps: [{ slug: 'sentry', name: 'Sentry', icon: null, events: [{ event: 'issue.created', label: 'New error', variables: ['issue.title'] }] }],
  events: [{ event: 'task.created', label: 'Task created', description: '', variables: ['task.title'] }],
  variables: ['date'],
} as unknown as AutomationOptions;

const route: { automationId?: string } = {};
let stored: Partial<AutomationDef> = {};
const navigate = vi.fn((_: unknown) => Promise.resolve());
const save = vi.fn((_: { id?: string; input: AutomationInput }) => Promise.resolve({ id: 'new' }));

let pathname = '/automations';
vi.mock('@tanstack/react-router', () => ({
  useRouterState: ({ select }: { select: (s: { location: { pathname: string } }) => unknown }) => select({ location: { pathname } }),
  Link: ({ children }: { children: ReactNode }) => <a href="/x">{children}</a>,
  useNavigate: () => navigate,
  useParams: () => route,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ApiError: class extends Error {},
  useSession: () => ({ user: { id: 'u1', name: 'Ala', email: 'ala@example.test' }, project: { id: PROJECT }, projects: [{ id: PROJECT, name: 'Shop' }], hasRole: () => true }),
  useBreadcrumbTail: () => undefined,
  useLeaveGuard: () => ({ dialog: null, allowLeave: () => undefined }),
  useDebounced: (v: unknown) => v,
  useRunnerDeviceList: () => ({ data: [{ id: 'd1', name: 'Studio', ownerId: 'u1' }] }),
  RunWhereField: () => <p>Where to run</p>,
}));
vi.mock('./AutomationsPage', () => ({ AutomationsPage: () => null }));
vi.mock('./api', () => ({
  useOptions: () => ({ data: options }),
  useSaveAutomation: () => ({ mutateAsync: save, isPending: false }),
  useSchedulePreview: () => ({ data: undefined }),
  useIntegrations: () => ({ data: [] }),
  useAutomation: () => ({ data: stored, isLoading: false }),
  useAutomationPoll: () => ({ data: undefined }),
  usePollAutomationNow: () => ({}),
}));

const { AutomationEditorPage } = await import('./AutomationEditor');
const { NewAutomationRoute } = await import('./NewAutomationRoute');
const { NewAutomationHost } = await import('./NewAutomationHost');
const { closeNewAutomation } = await import('./new-automation');
const { emptyAction, emptyDraft } = await import('./logic');
const { variableGroups } = await import('./editor/variables');

const automation = (over: Partial<AutomationDef>): Partial<AutomationDef> => ({
  id: 'a1',
  name: 'Morning digest',
  description: '',
  projectId: PROJECT,
  ownerId: 'u1',
  enabled: false,
  dedupeKey: '',
  trigger: { kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'Europe/Warsaw', preset: { type: 'weekdays', time: '09:00' } },
  actions: [{ kind: 'run_agent', agentId: AGENT, instruction: 'Sum up' }],
  ...over,
});

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const field = (name: string | RegExp) => screen.getByLabelText<HTMLInputElement>(name);
const next = () => fireEvent.click(button('Next'));
const heading = () => document.querySelector('[data-wizard-heading]')?.textContent;
const openNew = async (search = '') => {
  window.history.replaceState(null, '', `/automations/new${search}`);
  const view = render(
    <>
      <NewAutomationRoute />
      <NewAutomationHost />
    </>,
  );
  await screen.findByRole('dialog', { name: 'New automation' });
  return view;
};
const openEdit = () => render(<AutomationEditorPage />);
const fillWhat = () => {
  fireEvent.click(button('Run agent'));
  fireEvent.change(field('Agent'), { target: { value: AGENT } });
  fireEvent.change(field('Instruction'), { target: { value: 'Sum up the day' } });
};

beforeEach(() => {
  setLocalePreference('en');
  delete route.automationId;
  stored = {};
  save.mockClear();
  navigate.mockClear();
  pathname = '/automations';
});
afterEach(() => {
  cleanup();
  closeNewAutomation();
  setLocalePreference('pl');
});

describe('a new automation (PLQ-952)', () => {
  it('goes When, What, Check and creates with a suggested name', async () => {
    await openNew();
    expect(heading()).toBe('When should it start?');
    expect(screen.queryByLabelText('Name')).toBeNull();
    fireEvent.change(field('Time'), { target: { value: '07:30' } });
    next();
    fillWhat();
    next();
    expect(field('Name').value).toBe('On weekdays at 07:30 → Agent Bee');
    expect(screen.getByText('On weekdays at 07:30, Europe/Warsaw time')).toBeTruthy();
    expect(screen.getByText(/^Pays: Ala/)).toBeTruthy();
    fireEvent.click(button('Create automation'));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    expect(save.mock.calls[0]![0].input).toMatchObject({
      name: 'On weekdays at 07:30 → Agent Bee',
      projectId: PROJECT,
      ownerId: 'u1',
      enabled: true,
      actions: [{ kind: 'run_agent', agentId: AGENT }],
    });
  });

  it('stays in a step that is not ready, says why there, and keeps the input when going back', async () => {
    await openNew();
    next();
    next();
    expect(heading()).toBe('What should it do?');
    expect(screen.getByRole('alert').textContent).toBe('Add at least one action');
    fillWhat();
    fireEvent.click(button('Back'));
    fireEvent.click(screen.getByRole('radio', { name: 'Event in Hive5' }));
    next();
    expect(field('Instruction').value).toBe('Sum up the day');
    fireEvent.click(button('Back'));
    fireEvent.click(screen.getByRole('radio', { name: 'Schedule' }));
    expect(field('Time').value).toBe('09:00');
  });

  it('keeps an edited name and names the payer who was chosen', async () => {
    await openNew();
    next();
    fillWhat();
    next();
    fireEvent.change(field('Name'), { target: { value: 'My digest' } });
    expect(screen.getByText('Starts working right after it is created.')).toBeTruthy();
    fireEvent.change(field('Runs on behalf of'), { target: { value: 'u2' } });
    expect(screen.queryByText('Starts working right after it is created.')).toBeNull();
    expect(screen.getByText(/^Pays: Olek/)).toBeTruthy();
    fireEvent.click(button('Change: When'));
    fireEvent.change(field('Time'), { target: { value: '08:00' } });
    next();
    next();
    expect(field('Name').value).toBe('My digest');
    fireEvent.click(button('Create automation'));
    await waitFor(() => expect(save.mock.calls[0]![0].input).toMatchObject({ name: 'My digest', ownerId: 'u2' }));
  });

  it('names a changed time zone on the closed Advanced row', async () => {
    await openNew();
    next();
    fillWhat();
    next();
    const row = button('Advanced');
    fireEvent.click(row);
    fireEvent.change(field('Time zone'), { target: { value: 'UTC' } });
    fireEvent.click(row);
    expect(row.getAttribute('aria-expanded')).toBe('false');
    expect(row.textContent).toBe('Advancedtime zone UTC');
  });

  it('inserts a variable at the cursor', async () => {
    await openNew();
    fireEvent.click(screen.getByRole('radio', { name: 'Event in Hive5' }));
    next();
    fillWhat();
    const instruction = field('Instruction');
    instruction.setSelectionRange(6, 6);
    fireEvent.select(instruction);
    expect(screen.queryByText('{{task.title}}')).toBeNull();
    fireEvent.click(button('Insert variable: Instruction'));
    expect(within(screen.getByRole('menu')).getByText('From the trigger')).toBeTruthy();
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '{{task.title}}' }));
    expect(field('Instruction').value).toBe('Sum up{{task.title}} the day');
    await waitFor(() => expect(field('Instruction').selectionStart).toBe(20));
  });
});

describe('the dialog of a new automation (PLQ-961)', () => {
  const dialog = () => screen.queryByRole('dialog', { name: 'New automation' });

  it('opens over the list from the old address', async () => {
    await openNew();
    expect(navigate).toHaveBeenCalledWith({ to: '/automations', replace: true });
  });

  it('closes at once when nothing was filled in, and asks when something was', async () => {
    await openNew();
    fireEvent.click(button('Close'));
    expect(dialog()).toBeNull();
    cleanup();
    await openNew();
    fireEvent.change(field('Time'), { target: { value: '07:30' } });
    fireEvent.click(button('Close'));
    const ask = screen.getByRole('dialog', { name: 'Close without creating the automation?' });
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    expect(field('Time').value).toBe('07:30');
    fireEvent.click(within(dialog()!).getByRole('button', { name: 'Close' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Close without creating the automation?' })).getByRole('button', { name: 'Close' }));
    expect(dialog()).toBeNull();
  });

  it('goes away when the page behind it changes', async () => {
    const view = await openNew();
    pathname = '/chat';
    view.rerender(
      <>
        <NewAutomationRoute />
        <NewAutomationHost />
      </>,
    );
    await waitFor(() => expect(dialog()).toBeNull());
  });

  it('closes and opens the automation it created', async () => {
    await openNew();
    next();
    fillWhat();
    next();
    fireEvent.click(button('Create automation'));
    await waitFor(() => expect(dialog()).toBeNull());
    expect(navigate).toHaveBeenLastCalledWith({ to: '/automations/$automationId', params: { automationId: 'new' } });
  });
});

describe('variables of a field', () => {
  const shared = { ...options, variables: ['date', 'task.id', 'task.number', 'actions.0.result'] };
  const names = (draft: Draft, index: number) => variableGroups(draft, shared, index).flatMap((group) => group.names);

  it('offers the results of earlier actions only where there are any', () => {
    const draft: Draft = { ...emptyDraft('u1'), actions: [emptyAction('create_task'), emptyAction('post_message')] };
    expect(names(draft, 0)).toEqual(['payload.scheduledAt', 'catchUp.missed', 'date']);
    expect(names(draft, 1)).toEqual(['payload.scheduledAt', 'catchUp.missed', 'actions.0.result', 'task.id', 'task.number', 'date']);
  });
});

describe('starting from something ready', () => {
  it('fills the steps from a template and asks for the workflow in What', async () => {
    await openNew('?template=sentry');
    expect(screen.getByRole('radio', { name: 'Integration webhook' }).getAttribute('aria-checked')).toBe('true');
    expect(field('Value').value).toBe('error, fatal');
    next();
    next();
    expect(heading()).toBe('What should it do?');
    expect(screen.getByRole('alert').textContent).toBe('Pick a workflow');
    fireEvent.change(field('Workflow'), { target: { value: WORKFLOW } });
    next();
    expect(field('Name').value).toContain('Sentry');
    expect(button(/^Advanced/).textContent).toContain('{{issue.id}}');
  });

  it('opens a marketplace automation that needs setup in the wizard, and asks for an agent that is not here', async () => {
    route.automationId = 'a1';
    stored = automation({ catalogSlug: 'daily-digest', configMissing: ['Channel'], actions: [{ kind: 'run_agent', agentId: '', agentSlug: 'digest', instruction: 'Sum up' }] });
    openEdit();
    expect(screen.getByRole('status').textContent).toContain('Left empty in the marketplace settings: Channel.');
    next();
    next();
    expect(screen.getByRole('alert').textContent).toBe('Pick an agent');
    fireEvent.change(field('Agent'), { target: { value: AGENT } });
    next();
    expect(field('Name').value).toBe('Morning digest');
    fireEvent.click(button('Save'));
    await waitFor(() => expect(save.mock.calls[0]![0]).toMatchObject({ id: 'a1', input: { name: 'Morning digest' } }));
  });

  it('opens the full form again once the marketplace automation is on', () => {
    route.automationId = 'a1';
    stored = automation({ catalogSlug: 'daily-digest', configMissing: ['Channel'], enabled: true });
    openEdit();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
  });

  it('keeps the whole form on one page for an existing automation', () => {
    route.automationId = 'a1';
    stored = automation({ trigger: { kind: 'schedule', cron: '0 9 * * 1-5', timezone: 'UTC', preset: { type: 'weekdays', time: '09:00' } }, runWhere: 'device:d1' });
    openEdit();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(field('Name').value).toBe('Morning digest');
    expect(field('Time').value).toBe('09:00');
    expect(field('Instruction').value).toBe('Sum up');
    expect(screen.getByText(/^Pays: Ala/)).toBeTruthy();
    expect(button(/^Advanced/).textContent).toBe('Advancedtime zone UTC · runs on Studio');
  });
});
