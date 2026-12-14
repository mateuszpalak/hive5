import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { setLocalePreference } from '@/lib/i18n';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({ projects: [] }), formatDateParts: () => '' }));
vi.mock('./api', () => ({ useOptions: () => ({}), useAutomationPoll: () => ({}), usePollAutomationNow: () => ({}), useRuns: () => ({}) }));

const { AuthorityNote } = await import('./detail/DefinitionPanel');

afterEach(() => {
  cleanup();
  setLocalePreference('pl');
});

describe('automation authority note (D9, AGENTS.md §5)', () => {
  it('says a webhook, polling or event start never gets the owner authority', () => {
    setLocalePreference('en');
    for (const kind of ['webhook', 'poll', 'event'] as const) {
      render(<AuthorityNote kind={kind} />);
      expect(screen.getByText(/never gets the owner’s authority/)).toBeTruthy();
      cleanup();
    }
  });

  it('says nothing for a schedule, which runs with the owner authority', () => {
    const { container } = render(<AuthorityNote kind="schedule" />);
    expect(container.textContent).toBe('');
  });
});
