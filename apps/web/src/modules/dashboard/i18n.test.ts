import { afterEach, describe, expect, it } from 'vitest';
import { setLocalePreference } from '@/lib/i18n';
import { formatCost, relativeTime, tabLabel, turnsLabel } from './inbox-logic';
import { countersHealth, resolveWidgets } from './logic';
import { onboardingSteps } from './onboarding';

// PLQ-478: the dashboard follows the active language (tests run in Polish by default)
afterEach(() => setLocalePreference('pl'));

describe('dashboard in English', () => {
  it('labels widgets, inbox tabs, onboarding steps and counters', () => {
    setLocalePreference('en');
    expect(resolveWidgets(undefined).map((w) => w.label)).toContain('Agents working now');
    expect(tabLabel('needs_action')).toBe('Needs a decision');
    expect(onboardingSteps({ claudeConnected: false, agents: 0, wroteToAgent: false, members: 1, repoProjects: 0 })[0]!.label).toBe('Connect a Claude account');
    expect(countersHealth({ errors: { open: 1, perDay: [] } }).issues[0]!.label).toBe('1 error to fix');
    expect(countersHealth({ errors: { open: 5, perDay: [] } }).issues[0]!.label).toBe('5 errors to fix');
  });

  it('formats times, turns and cost', () => {
    setLocalePreference('en');
    const now = Date.parse('2026-11-30T12:00:00Z');
    expect(relativeTime(new Date(now - 5 * 60_000).toISOString(), now)).toBe('5 min ago');
    expect(turnsLabel(1)).toBe('1 turn');
    expect(turnsLabel(1200)).toBe('1,200 turns');
    expect(formatCost(1.5)).toBe('$1.50');
  });
});
