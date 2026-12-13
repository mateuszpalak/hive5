import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ActionProposal } from '@hive/contracts';

const posted: string[] = [];
let proposal: ActionProposal;

vi.mock('@tanstack/react-router', () => ({
  Link: ({ to, children, ...p }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...p}>
      {children}
    </a>
  ),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' } }),
  api: {
    get: async () => ({ proposal }),
    post: async (url: string) => {
      posted.push(url);
      return { proposal: { ...proposal, status: 'done', result: { label: 'Review checklist', link: '/marketplace/item/skill/review', error: null } } };
    },
  },
}));

const { ChatActionProposal, proposalTitle } = await import('./ActionProposalCard');

const base: ActionProposal = {
  id: 'p1',
  agentId: 'a1',
  channelId: 'c1',
  addressedTo: 'u1',
  action: { kind: 'install_item', itemKind: 'skill', slug: 'review' },
  reason: 'Reviews get a checklist.',
  status: 'pending',
  subjectName: 'Review checklist',
  result: null,
  createdAt: '2026-12-13T10:00:00Z',
  decidedAt: null,
  expiresAt: '2026-12-20T10:00:00Z',
};

function renderCard(metadata: Record<string, unknown> = { actionProposal: { id: 'p1' } }) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <ChatActionProposal messageId="m1" channelId="c1" threadId={null} author={{ kind: 'agent', id: 'a1' }} metadata={metadata} streaming={false} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  posted.length = 0;
  proposal = base;
});
afterEach(cleanup);

describe('action proposal card (D110)', () => {
  it('names the step in the person language', () => {
    expect(proposalTitle(base.action, 'Review checklist')).toBe('Zainstaluj: skill „Review checklist”');
    expect(proposalTitle({ kind: 'create_task', projectId: 'p', title: 'Fix login', description: '' }, 'Web')).toBe('Utwórz zadanie „Fix login” w Web');
    expect(proposalTitle({ kind: 'create_channel', name: 'design', topic: '' }, null)).toBe('Utwórz kanał #design');
  });

  it('lets the person run it with one click and then links to the result', async () => {
    renderCard();
    fireEvent.click(await screen.findByRole('button', { name: 'Wykonaj' }));
    await waitFor(() => expect(posted).toEqual(['/api/agents/action-proposals/p1/accept']));
    expect(await screen.findByText('Zrobione')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Otwórz' }).getAttribute('href')).toBe('/marketplace/item/skill/review');
  });

  it('shows no buttons to anyone else, and nothing for an ordinary message', async () => {
    proposal = { ...base, addressedTo: 'u2' };
    renderCard();
    expect(await screen.findByText('Ten krok może wykonać tylko osoba, dla której pracuje agent.')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    cleanup();
    renderCard({});
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows why a step failed', async () => {
    proposal = { ...base, status: 'failed', result: { label: null, link: null, error: 'Only an admin can install this.' } };
    renderCard();
    expect(await screen.findByText('Nie udało się')).toBeTruthy();
    expect(screen.getByText('Only an admin can install this.')).toBeTruthy();
  });
});
