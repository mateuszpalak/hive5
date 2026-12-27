import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

let marketplaceOn = true;
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'me' }, hasRole: () => false }),
  useOrgMembers: () => [],
  useModuleEnabled: () => marketplaceOn,
  PublishButton: () => <button type="button">Publish</button>,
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

  it('keeps Publish behind the "…" button, which goes away with the marketplace', () => {
    header();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Więcej działań' }));
    expect(screen.getByRole('button', { name: 'Publish' })).toBeTruthy();
    cleanup();
    marketplaceOn = false;
    header();
    expect(screen.queryByRole('button', { name: 'Więcej działań' })).toBeNull();
  });

  it('shows a state only when the agent is not idle', () => {
    header();
    expect(screen.queryByText(/^status:/)).toBeNull();
    cleanup();
    header({ status: 'working' });
    expect(screen.getByText('status:working')).toBeTruthy();
  });
});
