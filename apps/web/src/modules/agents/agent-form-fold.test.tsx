import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';
import { ApiError } from '@/lib/api';
import type { AgentDetails, AgentFormValues } from './types';

let hash = '';
const patch = vi.fn();
const post = vi.fn();
const scrolledTo: string[] = [];

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
  useRouterState: ({ select }: { select: (s: { location: { hash: string } }) => unknown }) => select({ location: { hash } }),
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ApiError,
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, projects: [{ id: 'p1', name: 'Web shop' }], project: null, hasRole: () => false }),
  coreKeys: { members: (id: string) => ['core', 'members', id] },
  api: {
    get: async (url: string) => {
      if (url === '/api/agents/options') return { providers: [{ id: 'claude', name: 'Claude', available: true, models: [{ id: 'opus', label: 'Opus' }] }], skills: [], apps: [] };
      if (url === '/api/runners/devices') return { devices: [] };
      if (url.includes('egress')) return { org: {}, projects: [] };
      return { members: [] };
    },
    patch: (...args: unknown[]) => patch(...args),
    post: (...args: unknown[]) => post(...args),
  },
  useLeaveGuard: () => ({ allowLeave: () => {}, dialog: null }),
  useBreadcrumbTail: () => {},
}));

const { AgentForm, defaultValues } = await import('./AgentForm');
const { FormWithIndex } = await import('./FormSections');

const saved = { id: 'a1', name: 'Ada', ownerId: 'u1', authorId: 'u1', slug: 'ada' } as unknown as AgentDetails;

function show({ agent = null, values = {} }: { agent?: AgentDetails | null; values?: Partial<AgentFormValues> } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <FormWithIndex>
        <AgentForm id="f" agent={agent} initial={{ ...defaultValues(), name: 'Ada', ...values }} onSaved={vi.fn()} onStatus={vi.fn()} />
      </FormWithIndex>
      <button type="submit" form="f">
        Save it
      </button>
    </QueryClientProvider>,
  );
}

const menu = () => within(screen.getByRole('navigation', { name: 'Form sections' }));
const fold = () => screen.getAllByRole('button', { name: /^Advanced/ }).find((b) => b.hasAttribute('aria-expanded'))!;
const isOpen = () => fold().getAttribute('aria-expanded') === 'true';
const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save it' }));

beforeEach(() => {
  setLocalePreference('en');
  hash = '';
  scrolledTo.length = 0;
  patch.mockReset();
  post.mockReset();
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolledTo.push(this.id);
  };
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('the agent form keeps advanced parts folded (D209)', () => {
  it('shows the everyday parts and where a run is paid, and folds the rest', () => {
    show();
    for (const name of ['Identity', 'Personality', 'Instructions', 'Model and permissions', 'Skills', 'Apps']) expect(screen.getByRole('heading', { name })).toBeTruthy();
    expect(screen.getByText('On a device of the person who pays for the run')).toBeTruthy();
    expect(isOpen()).toBe(false);
    expect(fold().textContent).toBe('Advanced');
    expect(screen.queryByTestId('network-access')).toBeNull();
    fireEvent.click(fold());
    expect(screen.getByTestId('network-access')).toBeTruthy();
    expect(screen.getByLabelText('Knowledge scope')).toBeTruthy();
    expect(screen.getByLabelText('Review with')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'Always reply in the chat' })).toBeTruthy();
  });

  it('names every value that is not the default on the closed row', () => {
    show({
      values: {
        network: { mode: 'full', extraDomains: [] },
        knowledgeScope: { kind: 'project', projectId: 'p1' },
        reviewModels: [{ kind: 'different_from_author' }],
        invocationPolicy: { mode: 'allowlist', allowlist: ['u2', 'u3'] },
        guards: { todoContinuation: { enabled: true, maxPerPrompt: 5 }, replyGuard: false, reinjectAfterCompact: false },
      },
    });
    expect(fold().textContent).toBe(
      'Advanced: Network: Full access · Knowledge scope: Web shop · Code review: Different from the author (automatic) · Who can call me: Selected people (2) · Finish the TODO list: max. 5× · Always reply in the chat: off · Remind the task after compacting: off',
    );
  });

  it('says on the closed row that the organization does not permit the chosen network', async () => {
    show({ values: { network: { mode: 'full', extraDomains: [] } } });
    await waitFor(() => expect(fold().textContent).toBe('Advanced: Network: Full access (not permitted, runs use the allowlist)'));
  });

  it('opens the fold from the section menu and goes to the part', () => {
    show();
    fireEvent.click(menu().getByRole('button', { name: 'Skills' }));
    expect(isOpen()).toBe(false);
    expect(scrolledTo).toContain('agent-form-skills');
    fireEvent.click(menu().getByRole('button', { name: 'Safety guards' }));
    expect(isOpen()).toBe(true);
    expect(scrolledTo.at(-1)).toBe('agent-form-guards');
    const marked = () =>
      menu()
        .getAllByRole('button')
        .filter((b) => b.hasAttribute('aria-current'))
        .map((b) => b.textContent);
    expect(marked()).toEqual(['Safety guards']);
    fireEvent.wheel(window);
    expect(marked()).toEqual(['Identity']);
  });

  it('opens the fold from a link to one of its parts, and leaves it closed for another link', () => {
    hash = 'agent-form-review';
    show();
    expect(isOpen()).toBe(true);
    expect(scrolledTo.at(-1)).toBe('agent-form-review');
    cleanup();
    hash = 'agent-form-skills';
    show();
    expect(isOpen()).toBe(false);
  });

  it.each([
    [
      'a field the server refuses',
      new ApiError(400, 'validation_failed', 'Invalid data', [{ path: ['guards', 'todoContinuation'], message: 'Too many times' }]),
      'agent-form-guards',
      'Too many times',
    ],
    ['a network the organization does not permit', new ApiError(403, 'forbidden', 'Not permitted here', undefined, 'agent_network_not_permitted'), 'agent-form-network', 'Not permitted here'],
  ])('opens the fold on %s and says it there', async (_, error, anchor, message) => {
    post.mockRejectedValue(error);
    show();
    save();
    await waitFor(() => expect(isOpen()).toBe(true));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(message);
    expect(alert.closest(`#${anchor}`)).toBeTruthy();
    expect(scrolledTo.at(-1)).toBe(anchor);
    fireEvent.click(fold());
    expect(fold().textContent).toContain('Not saved');
  });

  it('sends what the closed fold holds', async () => {
    patch.mockResolvedValue({ agent: saved });
    show({ agent: { ...saved, network: { mode: 'none', extraDomains: [] } } as AgentDetails });
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada 2' } });
    save();
    await waitFor(() => expect(patch).toHaveBeenCalled());
    expect(patch.mock.calls[0]![1]).toMatchObject({ name: 'Ada 2', network: { mode: 'none' } });
  });
});
