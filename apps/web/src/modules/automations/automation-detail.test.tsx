import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';
import type { AutomationDef } from './types';

let userId = 'u1';
let automation: AutomationDef;
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a>,
  useNavigate: () => vi.fn(),
  useParams: () => ({ automationId: 'a1' }),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: userId }, projects: [], hasRole: () => false }),
  useMediaQuery: () => true,
  useBreadcrumbTail: () => {},
  PublishButton: () => null,
}));
vi.mock('./api', () => ({
  useAutomation: () => ({ data: automation, isLoading: false }),
  useOptions: () => ({ data: undefined }),
  useDeleteAutomation: () => ({ mutate: vi.fn(), isPending: false }),
  useRunNow: () => ({ mutate: vi.fn(), isPending: false }),
  useSaveAutomation: () => ({ mutate: vi.fn(), isPending: false }),
  useAutomationPoll: () => ({}),
  usePollAutomationNow: () => ({}),
}));
vi.mock('./detail/RunHistory', () => ({ RunHistory: () => null }));

const { AutomationDetailPage } = await import('./AutomationDetail');

beforeEach(() => {
  setLocalePreference('en');
  userId = 'u1';
  automation = {
    id: 'a1',
    name: 'Greeting',
    description: '',
    enabled: true,
    ownerId: 'u1',
    projectId: null,
    trigger: { kind: 'schedule', cron: '0 9 * * 1-5' },
    actions: [],
    nextRunAt: '2026-12-30T08:00:00.000Z',
    lastRunAt: null,
    lastStatus: null,
  } as unknown as AutomationDef;
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('the automation page says each thing once (D209)', () => {
  it('shows "On" only at the switch, the schedule in the header and the definition, and the next run once', () => {
    render(<AutomationDetailPage />);
    expect(screen.getAllByText('On')).toHaveLength(1);
    expect(screen.getAllByText(/09:00/)).toHaveLength(2);
    expect(screen.getAllByText(/^next /)).toHaveLength(1);
  });

  it('keeps the state as a chip for a person who has no switch', () => {
    userId = 'someone-else';
    render(<AutomationDetailPage />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getAllByText('On')).toHaveLength(1);
  });
});

describe('a marketplace automation with an empty setting', () => {
  const setup = (over: Partial<AutomationDef>) => {
    automation = { ...automation, catalogSlug: 'daily-digest', configMissing: ['Team channel'], ...over };
    render(<AutomationDetailPage />);
    return screen.getByText('Needs setup').parentElement!.textContent;
  };

  it('says it is off until then only while it is off', () => {
    expect(setup({ enabled: false })).toContain('Until then the automation is off');
    cleanup();
    expect(setup({ enabled: true })).toBe('Needs setupNot filled in: Team channel.');
  });

  it('has no setup line once nothing is missing', () => {
    automation = { ...automation, catalogSlug: 'daily-digest', configMissing: [] };
    render(<AutomationDetailPage />);
    expect(screen.queryByText('Needs setup')).toBeNull();
  });
});
