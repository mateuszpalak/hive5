import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { diffWordsWithSpace } from 'diff';
import type { AgentInstructionProposal } from '@hive/contracts';

const post = vi.fn(async (_path: string, body: { decision: string }) => ({ proposal: { ...proposal(), status: body.decision === 'accept' ? 'accepted' : 'rejected' } }));
vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), api: { post: (p: string, b: { decision: string }) => post(p, b) }, useSession: () => ({}), useWsEvent: () => {} }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children: React.ReactNode }) => <a>{children}</a>,
  useRouter: () => ({ history: { push: vi.fn() } }),
  useRouterState: () => undefined,
}));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: { error: vi.fn(), success: vi.fn(), info: vi.fn() } }));

import { ProposalCard } from './learning';
import { foldUnchanged, proseDiffStats, ProseDiff } from './ProseDiff';

function proposal(extra: Partial<AgentInstructionProposal> = {}): AgentInstructionProposal {
  return {
    id: 'p1',
    orgId: 'o',
    agentId: 'a1',
    agentName: 'Pszczoła',
    runId: null,
    proposedBy: { id: 'u2', name: 'Bartek' },
    baseInstructions: 'Odpowiadaj po polsku.\nBądź uprzejmy.',
    proposedInstructions: 'Odpowiadaj po polsku.\nBądź uprzejmy i zwięzły.',
    currentInstructions: 'Odpowiadaj po polsku.\nBądź uprzejmy.',
    rationale: 'Bartek prosił o krótsze odpowiedzi.',
    status: 'pending',
    decidedBy: null,
    decidedAt: null,
    decisionNote: '',
    appliedInstructions: null,
    createdAt: new Date().toISOString(),
    ...extra,
  };
}

const wrap = (ui: React.ReactElement) => render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>);

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('prose diff', () => {
  it('counts changed words', () => {
    expect(proseDiffStats('Bądź uprzejmy.', 'Bądź uprzejmy i zwięzły.')).toEqual({ added: 2, removed: 0 });
    expect(proseDiffStats('Pisz długo.', 'Pisz krótko.')).toEqual({ added: 1, removed: 1 });
    expect(proseDiffStats('a b', 'a b')).toEqual({ added: 0, removed: 0 });
  });

  it('folds long unchanged stretches but keeps context', () => {
    const same = Array.from({ length: 20 }, (_, i) => `linia ${i}`).join('\n');
    const pieces = foldUnchanged(diffWordsWithSpace(`${same}\nstare`, `${same}\nnowe`));
    const fold = pieces.find((p) => p.kind === 'fold');
    expect(fold).toMatchObject({ kind: 'fold' });
    expect(fold && 'lines' in fold ? fold.lines : 0).toBe(19);
  });

  it('marks additions and removals inline', () => {
    render(<ProseDiff before="Bądź uprzejmy." after="Bądź uprzejmy i zwięzły." />);
    expect(screen.getByText(/\+2/)).toBeTruthy();
    expect(document.querySelector('ins')?.textContent).toContain('zwięzły');
    fireEvent.click(screen.getByRole('radio', { name: 'Linie' }));
    expect(screen.getByLabelText('Różnice w instrukcjach (linie)')).toBeTruthy();
  });
});

describe('instruction proposal card', () => {
  it('accepts the proposal as is', async () => {
    wrap(<ProposalCard proposal={proposal()} />);
    expect(screen.getByText(/Bartek prosił/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Akceptuj zmianę' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/proposals/p1/decide', { decision: 'accept' }));
  });

  it('edits before accepting', async () => {
    wrap(<ProposalCard proposal={proposal()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Edytuj i zaakceptuj' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Odpowiadaj po polsku.\nBądź zwięzły.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Zapisz i zaakceptuj' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/proposals/p1/decide', { decision: 'accept', instructions: 'Odpowiadaj po polsku.\nBądź zwięzły.' }));
  });

  it('rejects with a reason and warns when the instructions changed meanwhile', async () => {
    wrap(<ProposalCard proposal={proposal({ currentInstructions: 'Coś nowszego.' })} />);
    expect(screen.getByText(/Instrukcje zmieniły się od czasu tej propozycji/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć…' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Klienci potrzebują pełnych kroków' } });
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć propozycję' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/proposals/p1/decide', { decision: 'reject', reason: 'Klienci potrzebują pełnych kroków' }));
  });

  it('shows the outcome of a decided proposal without actions', () => {
    wrap(<ProposalCard proposal={proposal({ status: 'accepted' })} />);
    expect(screen.getByText('Zaakceptowano')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Akceptuj zmianę' })).toBeNull();
  });
});
