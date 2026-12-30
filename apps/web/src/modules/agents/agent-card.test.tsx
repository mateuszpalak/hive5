import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AgentDetails } from './types';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useAgentMood: () => 'idle' }));

const { AgentCard } = await import('./AgentCard');

const agent = (patch: Partial<AgentDetails> = {}): AgentDetails =>
  ({
    id: 'a1',
    name: 'Tester',
    avatar: '🧪',
    status: 'idle',
    role: 'Writes tests',
    description: '',
    traits: ['thorough'],
    skills: ['a', 'b'],
    model: 'sonnet',
    permissions: 'ask_first',
    source: 'custom',
    lastRunAt: null,
    ...patch,
  }) as unknown as AgentDetails;

afterEach(cleanup);

describe('AgentCard (design v2)', () => {
  it('says "Off" in a chip and shows a set status instead of "Ready"', () => {
    render(<AgentCard agent={agent({ disabledAt: '2026-12-01T00:00:00Z' })} />);
    expect(screen.getByText('Wyłączony').getAttribute('data-tone')).toBe('neutral');
    cleanup();
    const { container } = render(<AgentCard agent={agent({ statusLine: { emoji: null, text: 'On holiday', expiresAt: null, setAt: '2026-12-01T00:00:00Z', runId: null } })} />);
    expect(container.textContent).toBe('TesterWrites testsOn holiday');
  });

  it.each(['working', 'blocked', 'done'] as const)('never hints at work the viewer may not see: status %s reads like any other card (D11)', (status) => {
    const { container } = render(<AgentCard agent={agent({ status })} />);
    expect(container.textContent).toBe('TesterWrites testsGotowy');
    expect(container.querySelector('[title]')).toBeNull();
  });

  it('an idle card is the name, the role and one state, without the model, the access or the traits', () => {
    const { container } = render(<AgentCard agent={agent()} />);
    expect(container.textContent).toBe('TesterWrites testsGotowy');
  });

  it('draws the plush bee (D120) instead of a stored emoji', () => {
    const { container } = render(<AgentCard agent={agent()} />);
    expect(screen.queryByText('🧪')).toBeNull();
    expect(container.querySelector('[data-plush-bee] img')).toBeTruthy();
  });
});
