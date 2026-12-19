import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'me' }, hasRole: () => false }),
  useOrgMembers: () => [],
  PublishButton: () => <button type="button">Publish</button>,
}));
vi.mock('../components', () => ({ AgentAvatar: () => null, AgentStatusBadge: () => null }));

import { AgentHeader } from './AgentHeader';
import type { AgentDetails } from '../types';

const agent = { id: 'a-1', slug: 'reviewer', name: 'Reviewer', status: 'idle', disabledAt: null, ownerId: 'me', authorId: 'me', source: 'local', version: '0.1.0' } as unknown as AgentDetails;

afterEach(cleanup);

describe('AgentHeader (PLQ-795)', () => {
  it('has no pin button and no details toggle', () => {
    render(<AgentHeader agent={agent} canManage waiting={false} activeRunId={null} busy={false} onToggle={() => undefined} />);
    expect(screen.getByRole('heading', { name: 'Reviewer' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /pin|przypnij/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /details|szczeg/i })).toBeNull();
  });
});
