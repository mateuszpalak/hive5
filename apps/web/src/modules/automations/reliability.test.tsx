import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { AutomationDef, IntegrationSummary } from './types';
import { describePoller, describeTrigger, draftFromAutomation, draftToInput, emptyDraft, validateDraft, variablesFor } from './logic';

const setPolling = vi.fn();
const pollNow = vi.fn();
vi.mock('./api', () => ({
  useSetPolling: () => ({ mutate: setPolling, isPending: false }),
  usePollIntegrationNow: () => ({ mutate: pollNow, isPending: false }),
}));
const { DeliveryPanel, DeliveryBadge } = await import('./DeliveryPanel');

afterEach(() => {
  cleanup();
  setPolling.mockClear();
  pollNow.mockClear();
});

const base: Omit<AutomationDef, 'trigger'> = {
  id: 'a1',
  orgId: 'o',
  projectId: null,
  name: 'x',
  description: '',
  enabled: true,
  actions: [{ kind: 'post_message', channelId: '00000000-0000-0000-0000-000000000001', body: 'hej' }],
  ownerId: 'u1',
  dedupeKey: '',
  createdBy: 'u1',
  catalogSlug: null,
  lastStatus: null,
  lastRunAt: null,
  createdAt: '',
  updatedAt: '',
} as unknown as Omit<AutomationDef, 'trigger'>;

describe('schedule catch-up policy in the editor', () => {
  it('defaults to „run once” and stores only other policies', () => {
    const d = emptyDraft('u1');
    d.name = 'Digest';
    d.actions = [...base.actions];
    expect(d.schedule.catchUp).toBe('once');
    expect(draftToInput(d).trigger).not.toHaveProperty('catchUp');
    d.schedule.catchUp = 'all';
    expect(draftToInput(d).trigger).toMatchObject({ kind: 'schedule', catchUp: 'all' });
    const back = draftFromAutomation({ ...base, trigger: { kind: 'schedule', cron: '0 9 * * *', preset: { type: 'daily', time: '09:00' }, catchUp: 'skip' } } as AutomationDef);
    expect(back.schedule.catchUp).toBe('skip');
    expect(variablesFor(d, undefined)).toContain('catchUp.missed');
  });
});

describe('poll trigger in the editor', () => {
  it('round-trips and validates the interval', () => {
    const a = { ...base, trigger: { kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 600, filter: { 'pr.draft': { $ne: true } } } } as AutomationDef;
    const d = draftFromAutomation(a);
    expect(d.triggerKind).toBe('poll');
    expect(d.poll.intervalMinutes).toBe(10);
    expect(d.webhook).toEqual({ source: 'github', event: 'pull_request.opened' });
    expect(draftToInput(d).trigger).toEqual({ kind: 'poll', source: 'github', event: 'pull_request.opened', intervalSeconds: 600, filter: { 'pr.draft': { $ne: true } } });
    expect(validateDraft(d)).toEqual({});
    d.poll.intervalMinutes = 0;
    expect(validateDraft(d)['poll']).toBeTruthy();
    expect(
      describeTrigger(a.trigger, { apps: [{ slug: 'github', name: 'GitHub', icon: null, events: [{ event: 'pull_request.opened', label: 'Nowy pull request', variables: [] }] }], events: [] }),
    ).toBe('GitHub: Nowy pull request (odpytywanie co 10 minut)');
  });

  it('describes poller state', () => {
    const now = Date.parse('2026-11-26T10:00:00Z');
    expect(describePoller({ enabled: false, lastPolledAt: null, lastError: null, failures: 0, lastEventCount: 0, nextPollAt: null }, now)).toBe('Wyłączone');
    expect(describePoller({ enabled: true, lastPolledAt: null, lastError: null, failures: 0, lastEventCount: 0, nextPollAt: null }, now)).toMatch(/pierwsze odpytanie/);
    expect(describePoller({ enabled: true, lastPolledAt: '2026-11-26T09:58:00Z', lastError: 'Bad credentials', failures: 3, lastEventCount: 0, nextPollAt: null }, now)).toBe(
      'Błąd (3×): Bad credentials',
    );
    expect(describePoller({ enabled: true, lastPolledAt: '2026-11-26T09:58:00Z', lastError: null, failures: 0, lastEventCount: 1, nextPollAt: null }, now)).toContain('1 nowe zdarzenie');
  });
});

const integration = (over: Partial<IntegrationSummary['delivery'] & object> = {}): IntegrationSummary => ({
  slug: 'github',
  name: 'GitHub',
  description: '',
  version: '1.1.0',
  icon: null,
  available: true,
  configured: true,
  enabled: true,
  settings: {},
  secrets: {},
  fields: [],
  webhookUrl: '',
  webhookEvents: [],
  tools: [],
  actions: [],
  updatedAt: null,
  delivery: {
    mode: 'webhook',
    webhook: { configured: true, lastAt: null, lastEvent: null, count: 0 },
    polling: {
      supported: true,
      enabled: false,
      intervalSeconds: 300,
      defaultIntervalSeconds: 300,
      pollers: [
        {
          id: 'pull_requests',
          description: 'Nowe pull requesty',
          events: [],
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
    ...over,
  },
});

describe('integration delivery status', () => {
  it('shows webhook / polling and lets admins enable polling with an interval', () => {
    render(<DeliveryPanel integration={integration()} canEdit />);
    expect(screen.getByLabelText('Dostarczanie zdarzeń').textContent).toContain('Webhook');
    expect(screen.getByText(/skonfigurowany, jeszcze nic nie dotarło/)).toBeTruthy();
    fireEvent.click(screen.getByRole('switch', { name: 'Włącz odpytywanie' }));
    expect(setPolling).toHaveBeenCalledWith({ slug: 'github', enabled: true, intervalSeconds: 300 }, expect.anything());
    fireEvent.change(screen.getByLabelText('Interwał odpytywania'), { target: { value: '900' } });
    expect(setPolling).toHaveBeenLastCalledWith({ slug: 'github', enabled: false, intervalSeconds: 900 }, expect.anything());
    expect(screen.queryByRole('button', { name: 'Sprawdź teraz' })).toBeNull();
  });

  it('when polling is on: badge, poller errors and „Sprawdź teraz”', () => {
    const i = integration({ mode: 'polling', webhook: { configured: false, lastAt: null, lastEvent: null, count: 0 } });
    i.delivery!.polling = {
      ...i.delivery!.polling,
      enabled: true,
      pollers: [{ ...i.delivery!.polling.pollers[0]!, enabled: true, lastPolledAt: new Date().toISOString(), lastError: 'Bad credentials', failures: 2 }],
    };
    render(<DeliveryPanel integration={i} canEdit />);
    expect(screen.getByText(/Bad credentials/)).toBeTruthy();
    expect(screen.getByText(/wymaga publicznego adresu/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sprawdź teraz' }));
    expect(pollNow).toHaveBeenCalledWith('github', expect.anything());
    cleanup();
    render(<DeliveryBadge delivery={i.delivery} />);
    expect(screen.getByText('Odpytywanie')).toBeTruthy();
  });

  it('members see the status only; old plugin versions explain how to get polling', () => {
    const i = integration();
    i.delivery!.polling = { ...i.delivery!.polling, supported: false, pollers: [] };
    render(<DeliveryPanel integration={i} canEdit={false} />);
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByText(/zaktualizuj ją w Marketplace/)).toBeTruthy();
  });
});
