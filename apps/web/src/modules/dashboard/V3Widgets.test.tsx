import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { dashboardUsageResponseSchema, type DashboardUsageResponse, type Reminder, type RemindersWidgetResponse, type UsageTotals } from '@hive/contracts';

const get = vi.fn();
const post = vi.fn();
const push = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: vi.fn() },
  useSession: () => ({ org: { id: 'org-1' }, projects: [] }),
  useWsEvent: vi.fn(),
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push } }) }));

import { RemindersWidget, UsageWidget } from './V3Widgets';

const wrap = (ui: React.ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  localStorage.clear();
  get.mockReset();
  post.mockReset();
  push.mockReset();
});

const totals = (costUsd: number, extra: Partial<UsageTotals> = {}): UsageTotals => ({
  turns: 3,
  inputTokens: 12_000,
  outputTokens: 800,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd,
  costPartial: false,
  ...extra,
});

describe('UsageWidget', () => {
  it('shows today / 7 days and the per-agent table', async () => {
    const res: DashboardUsageResponse = {
      scope: 'org',
      source: 'turns',
      today: { totals: totals(0.42), perAgent: [{ agentId: 'a1', name: 'Recenzent', totals: totals(0.42) }] },
      last7Days: {
        totals: totals(3.1, { costPartial: true }),
        perAgent: [
          { agentId: 'a1', name: 'Recenzent', totals: totals(2) },
          { agentId: 'a2', name: 'Pisarz', totals: totals(1.1) },
        ],
        perDay: Array.from({ length: 7 }, (_, i) => ({ day: `2026-11-${20 + i}`, totals: totals(i * 0.1) })),
      },
      from: '2026-11-20T00:00:00.000Z',
      generatedAt: '2026-11-26T12:00:00.000Z',
    };
    get.mockResolvedValue(res);
    wrap(<UsageWidget />);
    fireEvent.click(await screen.findByRole('button', { name: 'Koszt agentów' }));
    expect(screen.getByText('Cała organizacja')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/dashboard/usage', dashboardUsageResponseSchema, { query: { tzOffset: new Date().getTimezoneOffset() } });
    expect(screen.getByText('Pisarz')).toBeTruthy();
    expect(screen.getByText('Pisarz').closest('tr')!.textContent).toContain('–');
    expect(screen.getByText(/dolnym oszacowaniem/)).toBeTruthy();
  });
});

describe('UsageWidget without work', () => {
  const usage = (extra: Partial<UsageTotals> = {}): DashboardUsageResponse => {
    const none = totals(0, { turns: 0, inputTokens: 0, outputTokens: 0, ...extra });
    return {
      scope: 'org',
      source: 'turns',
      today: { totals: none, perAgent: [] },
      last7Days: { totals: none, perAgent: [], perDay: [] },
      from: '2026-11-20T00:00:00.000Z',
      generatedAt: '2026-11-26T12:00:00.000Z',
    };
  };

  it('shows nothing when no agent worked and nothing was spent', async () => {
    get.mockResolvedValue(usage());
    const { container } = wrap(<UsageWidget />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => expect(container.innerHTML).toBe(''));
  });

  it('stays when agents worked at no known cost', async () => {
    get.mockResolvedValue(usage({ turns: 2, costPartial: true }));
    wrap(<UsageWidget />);
    fireEvent.click(await screen.findByRole('button', { name: 'Koszt agentów' }));
    expect(screen.getByText('Cała organizacja')).toBeTruthy();
  });

  it('says so when the cost could not be loaded', async () => {
    get.mockRejectedValue(new Error('offline'));
    wrap(<UsageWidget />);
    expect(await screen.findByRole('region')).toBeTruthy();
  });
});

describe('RemindersWidget', () => {
  it('takes no room without reminders (PLQ-974)', async () => {
    get.mockResolvedValue({ source: 'service', due: [], upcoming: [] });
    const { container } = wrap(<RemindersWidget />);
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.innerHTML).toBe('');
  });

  it('lists due reminders with „Gotowe” and upcoming ones with their time', async () => {
    const r = (id: string, extra: Partial<Reminder>): Reminder => ({
      id,
      orgId: 'o',
      userId: 'u',
      target: { kind: 'note' },
      note: 'Notatka',
      remindAt: '2026-11-26T09:00:00.000Z',
      status: 'fired',
      snoozeCount: 0,
      firedAt: null,
      completedAt: null,
      createdAt: '2026-11-25T09:00:00.000Z',
      updatedAt: '2026-11-25T09:00:00.000Z',
      ...extra,
    });
    const res: RemindersWidgetResponse = {
      source: 'service',
      due: [
        r('d1', {
          target: { kind: 'message', channelId: 'c1', messageId: 'm1', threadId: null },
          preview: { channelName: '#zespół', authorName: 'Ala', excerpt: 'Sprawdź PR', link: '/chat/c1?message=m1' },
        }),
      ],
      upcoming: [r('u1', { status: 'pending', note: 'Spotkanie z klientem', remindAt: '2099-01-01T09:00:00.000Z' })],
    };
    get.mockResolvedValue(res);
    post.mockResolvedValue({});
    wrap(<RemindersWidget />);
    const due = await screen.findByText('Ala (#zespół): Sprawdź PR');
    expect(screen.getByText('Spotkanie z klientem')).toBeTruthy();
    fireEvent.click(due);
    expect(push).toHaveBeenCalledWith('/chat/c1?message=m1');
    fireEvent.click(screen.getByRole('button', { name: 'Gotowe' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/dashboard/inbox/reminders/d1/done'));
  });
});
