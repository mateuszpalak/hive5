import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const navigate = vi.hoisted(() => vi.fn());
const startDm = vi.hoisted(() => vi.fn());
const agentQuery = vi.hoisted(() => ({ current: {} as { data?: unknown; isLoading?: boolean; error?: unknown } }));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'me' }, hasRole: () => false }),
  useStartDm: () => ({ mutate: startDm, isPending: false }),
  useAgentMood: () => undefined,
}));
vi.mock('./api', () => ({ useAgent: () => agentQuery.current }));
vi.mock('./AgentPage', () => ({ AgentProfileBlock: ({ agent }: { agent: { name: string } }) => <p>Blok profilu {agent.name}</p> }));

import { AgentProfileSlot } from './AgentProfileSlot';

const bee = { id: 'a-bee', slug: 'reviewer', name: 'Recenzent', avatar: null, role: 'Przegląda pull requesty', status: 'idle', disabledAt: null, ownerId: 'u-ala', authorId: 'u-ala' };

afterEach(() => {
  cleanup();
  navigate.mockReset();
  startDm.mockReset();
});

describe('profile.agent slot (PLQ-463)', () => {
  it('shows the agent header, „Napisz wiadomość”, „Otwórz pełny profil” and the agent page block', async () => {
    agentQuery.current = { data: { agent: bee, runs: [] }, isLoading: false };
    render(<AgentProfileSlot agentId="a-bee" titleId="t1" />);
    expect(screen.getByRole('heading', { name: 'Recenzent' }).id).toBe('t1');
    expect(screen.getByText('Przegląda pull requesty')).toBeTruthy();
    expect(await screen.findByText('Blok profilu Recenzent')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Napisz wiadomość' }));
    expect(startDm).toHaveBeenCalledWith({ kind: 'agent', id: 'a-bee' });
    fireEvent.click(screen.getByRole('button', { name: 'Otwórz pełny profil' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/$agentId', params: { agentId: 'a-bee' } });
  });

  it('shows only „Otwórz pełny profil” in the DM with this agent (PLQ-793)', () => {
    agentQuery.current = { data: { agent: bee, runs: [] }, isLoading: false };
    render(<AgentProfileSlot agentId="a-bee" titleId="t1" canMessage={false} />);
    expect(screen.queryByRole('button', { name: 'Napisz wiadomość' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Otwórz pełny profil' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/$agentId', params: { agentId: 'a-bee' } });
  });

  it('says why when the agent cannot be loaded', () => {
    agentQuery.current = { data: undefined, isLoading: false, error: new Error('Nie znaleziono agenta') };
    render(<AgentProfileSlot agentId="gone" />);
    expect(screen.getByRole('alert').textContent).toContain('Nie znaleziono agenta');
  });
});
