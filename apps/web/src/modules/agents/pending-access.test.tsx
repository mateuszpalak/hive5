import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentDetails } from './types';

const post = vi.fn(async (_url: string, _body: unknown) => ({ agent: {} }));
let session = { id: 'u-owner', admin: false };

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ user: { id: session.id }, hasRole: () => session.admin }),
  api: { post },
}));

const { PendingAccessCard } = await import('./PendingAccessCard');

const pendingAccess = { version: '0.2.0', permissions: 'full' as const, skills: ['deploy'], apps: ['github'] };
const agent = (over: Partial<AgentDetails> = {}) => ({ id: 'a1', orgId: 'o1', ownerId: 'u-owner', authorId: 'u-author', permissions: 'ask_first', pendingAccess, ...over }) as AgentDetails;

const show = (a: AgentDetails) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PendingAccessCard agent={a} />
    </QueryClientProvider>,
  );

beforeEach(() => {
  post.mockClear();
  session = { id: 'u-owner', admin: false };
});
afterEach(cleanup);

describe('access an agent update asks for (D153)', () => {
  it('shows the owner what would change and sends exactly what they saw', async () => {
    show(agent());
    expect(screen.getByText('Nowe skille: deploy')).toBeTruthy();
    expect(screen.getByText('Nowe aplikacje: github')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zezwól' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    expect(post.mock.calls[0]!.slice(0, 2)).toEqual(['/api/agents/a1/pending-access', { decision: 'accept', pending: pendingAccess }]);
  });

  it('shows others, admins included, that it waits for the owner, without buttons', () => {
    session = { id: 'u-admin', admin: true };
    show(agent());
    expect(screen.getByText('Czeka na właściciela')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('lets an admin decide for an agent without an owner, and shows nothing when nothing waits', () => {
    session = { id: 'u-admin', admin: true };
    show(agent({ ownerId: null, authorId: null }));
    expect(screen.getByRole('button', { name: 'Zostaw stary dostęp' })).toBeTruthy();
    cleanup();
    expect(show(agent({ pendingAccess: null })).container.textContent).toBe('');
  });
});
