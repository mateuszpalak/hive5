import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import type { AgentDetails } from './types';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useAgentMood: () => 'idle' }));

const { AgentCard, agentCardMeta, agentStateLine } = await import('./AgentCard');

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
  it('says the state in words and keeps the facts in one meta line', () => {
    expect(agentStateLine(agent())).toBe('Bezczynny');
    expect(agentStateLine(agent({ status: 'blocked' }))).toBe('Czeka na Ciebie');
    expect(agentStateLine(agent({ disabledAt: '2026-12-01T00:00:00Z' }))).toBe('Wyłączony');
    expect(agentCardMeta(agent({ source: 'marketplace' }))).toEqual(['sonnet', 'Pytaj najpierw', '2 skille', 'Marketplace', 'jeszcze nie pracował']);
  });

  it('draws the plush bee (D120) instead of a stored emoji and a waiting chip for pending decisions', () => {
    const { container } = render(<AgentCard agent={agent()} pending={2} />);
    expect(screen.queryByText('🧪')).toBeNull();
    expect(container.querySelector('[data-plush-bee] img')).toBeTruthy();
    expect(screen.getByLabelText('2 decyzje czekają na Ciebie').getAttribute('data-tone')).toBe('waiting');
  });
});
