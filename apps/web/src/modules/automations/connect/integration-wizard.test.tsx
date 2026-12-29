import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import type { IntegrationSummary } from '../types';

const PROJECT = '11111111-1111-4111-8111-111111111111';
const navigate = vi.fn();
const toastSuccess = vi.fn();
const save = vi.fn();
const test = vi.fn();
const setPolling = vi.fn();
const addRepo = vi.fn();
const setSentry = vi.fn();
let current: IntegrationSummary;
let repos: { projectId: string; name: string; primary: boolean; sentryProject: string | null; githubRepo: string | null }[] = [];

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ hasRole: () => true, project: null, projects: [{ id: PROJECT, name: 'Shop', createdAt: '2026-01-01T00:00:00.000Z', settings: {} }] }),
}));
vi.mock('@/ui', async () => ({ ...(await vi.importActual<object>('@/ui')), toast: { success: toastSuccess, error: vi.fn() } }));
vi.mock('../api', () => ({
  useIntegration: () => ({ data: current, error: null }),
  useOrgRepos: () => ({ data: repos, isLoading: false }),
  useSaveIntegration: () => ({ mutateAsync: save }),
  useTestIntegration: () => ({ mutateAsync: test, isPending: false }),
  useSetPolling: () => ({ mutateAsync: setPolling }),
  useAddProjectRepo: () => ({ mutateAsync: addRepo }),
  useSetSentryProject: () => ({ mutateAsync: setSentry }),
}));
const { IntegrationWizard } = await import('./IntegrationWizard');

const integration = (over: Partial<IntegrationSummary> = {}): IntegrationSummary => ({
  slug: 'github',
  name: 'GitHub',
  description: '',
  version: '0.2.0',
  icon: null,
  available: true,
  configured: false,
  enabled: false,
  settings: {},
  secrets: { token: false, webhookSecret: false },
  fields: [],
  webhookUrl: 'https://hive.example.com/api/plugins/github/webhook?org=o1',
  webhookEvents: ['pull_request.opened', 'checks.finished'],
  tools: [],
  actions: [],
  updatedAt: null,
  delivery: {
    mode: 'none',
    webhook: { configured: false, lastAt: null, lastEvent: null, count: 0 },
    polling: {
      supported: true,
      enabled: false,
      intervalSeconds: 300,
      defaultIntervalSeconds: 300,
      pollers: [
        {
          id: 'pulls',
          description: '',
          events: ['pull_request.opened'],
          enabled: false,
          intervalSeconds: 300,
          lastPolledAt: null,
          nextPollAt: null,
          lastError: null,
          failures: 0,
          lastEventCount: 0,
          lastEventAt: null,
        },
      ],
    },
  },
  ...over,
});
const connected = (over: Partial<IntegrationSummary> = {}) => integration({ configured: true, enabled: true, secrets: { token: true, webhookSecret: false }, ...over });

const onClose = vi.fn();
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>('button', { name });
const press = (name: string | RegExp) => fireEvent.click(button(name));
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const heading = (name: string | RegExp) => screen.findByRole('heading', { level: 3, name });
const open = (slug: 'github' | 'sentry' = 'github') => render(<IntegrationWizard slug={slug} open onClose={onClose} />);
const toTest = () => {
  type('Access token', 'fake-token');
  press('Next');
};
const toEvents = async () => {
  press('Next');
  await screen.findByText('Test passed');
  press('Next');
  await heading(/Which repositories/);
  press('Next');
  await heading(/hear about events/);
};

beforeEach(() => {
  setLocalePreference('en');
  current = integration();
  test.mockResolvedValue({ ok: true, message: 'Connected to GitHub as bee' });
  save.mockImplementation(({ settings }: { settings: Record<string, string> }) => {
    current = connected({ secrets: { token: true, webhookSecret: 'webhookSecret' in settings || current.secrets['webhookSecret'] === true } });
    return Promise.resolve(current);
  });
  setPolling.mockResolvedValue({});
  addRepo.mockResolvedValue({});
  setSentry.mockResolvedValue({});
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  repos = [];
  setLocalePreference('pl');
});

describe('PLQ-949: connecting GitHub or Sentry step by step', () => {
  it('lists the permissions, asks for the token and tests it before anything is saved', async () => {
    open();
    screen.getByText('Commit statuses');
    expect(screen.getByRole('link', { name: /Create a token on GitHub/ }).getAttribute('href')).toContain('contents=write');
    press('Next');
    screen.getByText('Paste the token');
    expect(test).not.toHaveBeenCalled();
    toTest();
    await screen.findByText('Test passed');
    screen.getByText('Connected to GitHub as bee');
    expect(test).toHaveBeenCalledWith({ slug: 'github', settings: { token: 'fake-token' } });
    expect(save).not.toHaveBeenCalled();
    press('Save and continue');
    await heading(/Which repositories/);
    expect(save).toHaveBeenCalledWith({ slug: 'github', enabled: true, settings: { token: 'fake-token' } });
  });

  it('a failed test says why, leads back and blocks "Next"; going on anyway is never called tested', async () => {
    test.mockResolvedValue({ ok: false, message: 'The connection test failed: the service answered with HTTP status 401.' });
    open();
    toTest();
    await screen.findByText('Test failed');
    screen.getByText(/does not accept this token/);
    expect(button('Save and continue').disabled).toBe(true);
    press('Change the token');
    expect(screen.getByLabelText<HTMLInputElement>('Access token').value).toBe('fake-token');
    press('Next');
    press('Continue without a passed test');
    await heading(/Which repositories/);
    press('Skip');
    press('Skip');
    await heading('GitHub is saved and on');
    screen.getByText('Saved, test failed');
    expect(screen.queryByText('Tested')).toBeNull();
  });

  it('a change of the token drops the result of the earlier test', async () => {
    open();
    toTest();
    await screen.findByText('Test passed');
    press('Back');
    type('Access token', 'fake-other');
    press('Next');
    await waitFor(() => expect(test).toHaveBeenLastCalledWith({ slug: 'github', settings: { token: 'fake-other' } }));
  });

  it('the closed "Advanced" row names an address that is not the default', () => {
    open();
    expect(screen.queryByText(/API URL: /)).toBeNull();
    press('Advanced');
    type('API URL', 'https://git.example.com/api/v3');
    press('Advanced');
    screen.getByText('API URL: https://git.example.com/api/v3');
  });

  it('on a set-up integration an empty token is kept and nothing is saved', async () => {
    current = connected();
    open();
    expect(screen.getByLabelText('Access token').getAttribute('placeholder')).toBe('Saved. Leave empty to keep it');
    press('Next');
    await screen.findByText('Test passed');
    press('Next');
    await heading(/Which repositories/);
    expect(save).not.toHaveBeenCalled();
  });

  it('adds a repository, tests the access to it and stays when the token has none', async () => {
    current = connected();
    open();
    press('Next');
    await screen.findByText('Test passed');
    press('Next');
    await heading(/Which repositories/);
    type('Repository', 'shop');
    press('Save and continue');
    await screen.findByText(/for example acme\/shop/);
    expect(addRepo).not.toHaveBeenCalled();
    test.mockResolvedValue({ ok: false, message: 'Connected as bee, but no access to: acme/shop' });
    type('Repository', 'acme/shop');
    press('Save and continue');
    await screen.findByText('The repository is saved, but the test failed.');
    expect(addRepo).toHaveBeenCalledWith({ projectId: PROJECT, body: { name: 'shop', sourceKind: 'github', source: 'acme/shop' } });
    await heading(/Which repositories/);
  });

  it('saves the webhook secret, hides it and says what has arrived', async () => {
    current = connected();
    repos = [{ projectId: PROJECT, name: 'shop', primary: true, sentryProject: null, githubRepo: 'acme/shop' }];
    const view = open();
    await toEvents();
    expect(button('Next').disabled).toBe(true);
    expect(screen.getByRole('link', { name: /acme\/shop/ }).getAttribute('href')).toBe('https://github.com/acme/shop/settings/hooks/new');
    screen.getByText('https://hive.example.com/api/plugins/github/webhook?org=o1');
    const secret = screen.getByLabelText<HTMLInputElement>('Webhook secret').value;
    expect(secret).toMatch(/^[0-9a-f]{64}$/);
    press('Save the secret');
    await waitFor(() => expect(save).toHaveBeenCalledWith({ slug: 'github', settings: { webhookSecret: secret } }));
    view.rerender(<IntegrationWizard slug="github" open onClose={onClose} />);
    await screen.findByText('Nothing received yet');
    expect(screen.getByLabelText<HTMLInputElement>('Webhook secret').value).toBe('');
    current = { ...current, delivery: { ...current.delivery!, webhook: { configured: true, lastAt: new Date().toISOString(), lastEvent: 'pull_request.opened', count: 1 } } };
    view.rerender(<IntegrationWizard slug="github" open onClose={onClose} />);
    screen.getByText('Event received');
    screen.getByText(/Pull request opened/);
  });

  it('proposes polling when the address is private and says what polling does not bring', async () => {
    current = connected({ webhookUrl: 'http://192.168.1.5:3000/hook' });
    open();
    press('Next');
    await screen.findByText('Test passed');
    press('Next');
    await heading(/Which repositories/);
    press('Skip');
    expect(screen.getByRole('radio', { name: /^Polling/ }).getAttribute('aria-checked')).toBe('true');
    screen.getByText('Only a webhook brings: Checks finished on a pull request.');
    screen.getByText(/Polling needs a repository/);
    press('Save and continue');
    await heading('GitHub is set up');
    expect(setPolling).toHaveBeenCalledWith({ slug: 'github', enabled: true, intervalSeconds: 300 });
    fireEvent.click(button(/New PR/));
    expect(navigate).toHaveBeenCalledWith({ to: '/automations/new', search: { template: 'review' } });
  });

  it('closing early asks about typed text, and says what is saved and what is missing', async () => {
    open();
    type('Access token', 'fake-token');
    press('Close');
    const ask = screen.getByRole('dialog', { name: 'Close without saving this step?' });
    within(ask).getByText(/Nothing has been saved yet/);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(within(ask).getByRole('button', { name: 'Cancel' }));
    press('Next');
    await screen.findByText('Test passed');
    press('Save and continue');
    await heading(/Which repositories/);
    fireEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
    expect(onClose).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith('GitHub: your changes are saved', { description: expect.stringContaining('Not set up yet: repositories, events') as string });
  });

  it('Sentry asks for the organization and saves its project in the project of Hive5', async () => {
    current = integration({ slug: 'sentry', name: 'Sentry', configured: true, enabled: true, settings: { org: 'acme' }, secrets: { authToken: true } });
    open('sentry');
    expect(screen.getByLabelText<HTMLInputElement>('Organization in Sentry').value).toBe('acme');
    press('Next');
    await screen.findByText('Test passed');
    press('Next');
    await heading(/Which Sentry project/);
    type('Project in Sentry', 'shop-web');
    press('Save and continue');
    await heading(/hear about events/);
    expect(setSentry).toHaveBeenCalledWith({ projectId: PROJECT, sentryProject: 'shop-web' });
    expect(screen.getByLabelText('Client Secret').getAttribute('type')).toBe('password');
  });
});
