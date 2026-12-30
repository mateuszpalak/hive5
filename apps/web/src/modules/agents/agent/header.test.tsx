import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

let marketplaceOn = true;
const navigate = vi.fn();
vi.mock('@tanstack/react-router', () => ({ Link: () => null, useNavigate: () => navigate }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'me' }, hasRole: () => false }),
  useOrgMembers: () => [],
  PageMenu: (await import('@/app/shell/PageBar')).PageMenu,
  usePublishMenu: () => ({ items: marketplaceOn ? [{ label: 'Publish', onSelect: () => undefined }] : [], dialog: null }),
}));
vi.mock('../components', () => ({ AgentAvatar: () => null, AgentStatusBadge: ({ status }: { status: string }) => <span>{`status:${status}`}</span> }));

import { AgentHeader } from './AgentHeader';
import type { AgentDetails } from '../types';

const agent = { id: 'a-1', slug: 'reviewer', name: 'Reviewer', status: 'idle', disabledAt: null, ownerId: 'me', authorId: 'me', source: 'local', version: '0.1.0' } as unknown as AgentDetails;

const header = (patch: Partial<AgentDetails> = {}) => render(<AgentHeader agent={{ ...agent, ...patch }} canManage waiting={false} activeRunId={null} busy={false} onToggle={() => undefined} />);

afterEach(() => {
  cleanup();
  marketplaceOn = true;
});

describe('AgentHeader (PLQ-795)', () => {
  it('has no pin button and no details toggle', () => {
    render(<AgentHeader agent={agent} canManage waiting={false} activeRunId={null} busy={false} onToggle={() => undefined} />);
    expect(screen.getByRole('heading', { name: 'Reviewer' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /pin|przypnij/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /details|szczeg/i })).toBeNull();
  });

  it('keeps every action in the "…" menu; Publish goes away with the marketplace (PLQ-960)', () => {
    const rows = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Więcej działań' }));
      return screen.getAllByRole('menuitem').map((row) => row.textContent);
    };
    header();
    expect(screen.queryByRole('switch')).toBeNull();
    expect(rows()).toEqual(['Edytuj', 'Wyłącz', 'Publish']);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Edytuj' }));
    expect(navigate).toHaveBeenCalledWith({ to: '/agents/$agentId/edit', params: { agentId: 'a-1' } });
    cleanup();
    marketplaceOn = false;
    header();
    expect(rows()).toEqual(['Edytuj', 'Wyłącz']);
  });

  it('turns the agent off and on from the menu, for those who may (PLQ-960)', () => {
    const onToggle = vi.fn();
    const show = (disabledAt: string | null, canManage = true) => {
      cleanup();
      render(<AgentHeader agent={{ ...agent, disabledAt }} canManage={canManage} waiting={false} activeRunId={null} busy={false} onToggle={onToggle} />);
      fireEvent.click(screen.getByRole('button', { name: 'Więcej działań' }));
    };
    show(null);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Wyłącz' }));
    expect(onToggle).toHaveBeenLastCalledWith(false);
    show('2026-12-29T10:00:00.000Z');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Włącz' }));
    expect(onToggle).toHaveBeenLastCalledWith(true);
    show(null, false);
    expect(screen.queryByRole('menuitem', { name: 'Wyłącz' })).toBeNull();
  });

  it('shows a state only when the agent is not idle', () => {
    header();
    expect(screen.queryByText(/^status:/)).toBeNull();
    cleanup();
    header({ status: 'working' });
    expect(screen.getByText('status:working')).toBeTruthy();
  });
});
