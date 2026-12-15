import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { serverContract } from '@/lib/server-contract';

const sessionsFor = vi.fn((_deviceId: string | null) => ({ data: { sessions: [] }, isFetching: false, isLoading: false, refetch: vi.fn() }));
const device = { id: 'd1', orgId: 'o1', ownerId: 'u-me', name: 'MacBook', os: 'macOS', online: true, sharedWith: [], createdAt: '', lastSeenAt: null, revokedAt: null };

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: 'u-me' }, org: { id: 'o1' } }),
  useServerCapability: (await import('@/lib/server-contract')).useServerCapability,
  useBreadcrumbTail: () => undefined,
}));
vi.mock('./api', () => ({
  useDevices: () => ({ data: [device], isLoading: false }),
  useClaudeSessions: (id: string | null) => sessionsFor(id),
  useImportAgents: () => ({ data: [] }),
  useImportClaudeSession: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { ClaudeImportPage } from './ClaudeImportPage';

afterEach(() => {
  cleanup();
  serverContract.reset();
  sessionsFor.mockClear();
});

describe('Claude Code import on an older server (PLQ-436 × PLQ-421)', () => {
  it('says the server lacks the import and reads nothing from the device', () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['dm-tabs'] });
    render(<ClaudeImportPage />);
    expect(screen.getByText('Serwer nie obsługuje importu')).toBeTruthy();
    expect(sessionsFor).toHaveBeenCalledWith(null);
  });

  it('lists the device’s conversations when the server has it', () => {
    serverContract.announce({ contractRevision: 1, capabilities: ['claude-code-import'] });
    render(<ClaudeImportPage />);
    expect(screen.queryByText('Serwer nie obsługuje importu')).toBeNull();
    expect(sessionsFor).toHaveBeenCalledWith('d1');
  });
});
