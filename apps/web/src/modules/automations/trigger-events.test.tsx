import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AutomationDeliveryProblem } from '@hive/contracts';
import { setLocalePreference } from '@/lib/i18n';
import type { AutomationOptions, IntegrationSummary } from './types';

let integrations: IntegrationSummary[] = [];
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a href="/settings">{children}</a> }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')) }));
vi.mock('./api', () => ({ useIntegrations: () => ({ data: integrations }) }));
const { DeliveryProblems, TriggerProblems } = await import('./TriggerProblems');
const { eventHelp, eventLabel, filterValues, guardedRunText, withEventLabels } = await import('./trigger-events');

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

const github = (problems: AutomationDeliveryProblem[]): IntegrationSummary => ({
  slug: 'github',
  name: 'GitHub',
  description: '',
  version: '0.2.0',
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
    polling: { supported: true, enabled: false, intervalSeconds: 300, defaultIntervalSeconds: 300, pollers: [] },
    problems,
  },
});

describe('GitHub trigger texts', () => {
  it('names the triggers in both languages and keeps the server label for other apps', () => {
    setLocalePreference('en');
    expect(eventLabel('github', 'checks.finished')).toBe('Checks finished on a pull request');
    setLocalePreference('pl');
    expect(eventLabel('github', 'merge_conflict.found')).toBe('Pull request ma konflikt scalania');
    expect(eventHelp('github', 'pull_request.opened')).toBeNull();
    const options = { apps: [{ slug: 'sentry', name: 'Sentry', icon: null, events: [{ event: 'issue.created', label: 'New error (issue)', variables: [] }] }] } as unknown as AutomationOptions;
    expect(withEventLabels(options).apps[0]!.events[0]!.label).toBe('New error (issue)');
  });

  it('suggests filter values and explains a skipped run', () => {
    expect(filterValues('checks.conclusion')).toEqual(['failure', 'success']);
    expect(filterValues('constructor')).toEqual([]);
    expect(guardedRunText({ output: { reason: 'own_effect' } })).toContain('Pominięto');
    expect(guardedRunText({ output: { reason: 'duplicate' } })).toBeNull();
  });
});

describe('what a trigger is missing', () => {
  const permission: AutomationDeliveryProblem = { kind: 'permission', name: 'Commit statuses: read', triggers: ['checks.finished'], confirmed: true };
  const unseen: AutomationDeliveryProblem = { kind: 'webhook_event', name: 'Pushes', triggers: ['merge_conflict.found'], confirmed: false };

  it('shows only the problems of the chosen trigger', () => {
    integrations = [github([permission, unseen])];
    const { rerender } = render(<TriggerProblems source="github" event="checks.finished" />);
    screen.getByText('Nie wystartuje');
    screen.getByText(/Commit statuses: read/);
    expect(screen.queryByText(/Pushes/)).toBeNull();
    rerender(<TriggerProblems source="github" event="merge_conflict.found" />);
    screen.getByText('Sprawdź konfigurację');
    rerender(<TriggerProblems source="github" event="pull_request.opened" />);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('says that polling does not deliver the new events', () => {
    integrations = [github([])];
    render(<TriggerProblems source="github" event="checks.finished" polling />);
    screen.getByText(/Odpytywanie nie dostarcza/);
  });

  it('lists every problem with its triggers in the integration settings', () => {
    render(<DeliveryProblems integration={github([permission, unseen, { kind: 'version', name: '0.2.0', triggers: ['review.submitted'], confirmed: true }])} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(3);
    screen.getByText('Wyzwalacze: Dodano recenzję');
  });
});
