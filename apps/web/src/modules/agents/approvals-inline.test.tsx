import { approvalDecisionResponseSchema } from '@hive/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentApprovalsResponseSchema } from '@hive/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentApproval } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
let session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: false };
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) },
  useSession: () => ({ user: session.user, org: session.org, hasRole: (r: string) => r === 'admin' && session.admin }),
}));
vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));

import { HoldButton, HOLD_MS } from '@/ui';
import { ApprovalCard, toolLabel } from './ApprovalCard';
import { approvalsForMessage, ChatApprovals } from './ChatApprovals';

const base: AgentApproval = {
  id: 'ap1',
  runId: 'r1',
  agentId: 'ag1',
  orgId: 'o1',
  actingUserId: 'u1',
  kind: 'tool',
  title: 'Run command: ls',
  detail: '',
  tool: 'Bash',
  input: { command: 'ls' },
  status: 'pending',
  decidedBy: null,
  comment: null,
  createdAt: new Date().toISOString(),
  decidedAt: null,
};
const risky: AgentApproval = { ...base, id: 'ap2', title: 'Run command: git push --force', input: { command: 'git push --force origin main' } };

const agents = [{ id: 'ag1', name: 'Recenzent', slug: 'recenzent', ownerId: null, authorId: 'u1', avatar: null }];
const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: false };
  get.mockImplementation(async (url: string) => (url === '/api/agents' ? { agents } : { approvals: [] }));
  post.mockImplementation(async (_url: string, body: { decision: string; comment?: string }) => ({
    approval: { ...base, status: body.decision === 'approve' ? 'approved' : 'rejected', comment: body.comment ?? null },
    lesson: body.comment ? 'shared' : null,
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  post.mockReset();
  get.mockReset();
});

describe('HoldButton', () => {
  it('confirms only after the full hold (pointer and keyboard)', () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'setTimeout', 'clearTimeout'] });
    const onConfirm = vi.fn();
    render(<HoldButton onConfirm={onConfirm}>Przytrzymaj</HoldButton>);
    const btn = screen.getByRole('button', { name: /Przytrzymaj/ });

    fireEvent.pointerDown(btn, { button: 0, pointerId: 1 });
    act(() => void vi.advanceTimersByTime(HOLD_MS / 2));
    fireEvent.pointerUp(btn, { pointerId: 1 });
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/Przytrzymaj/);

    fireEvent.keyDown(btn, { key: ' ' });
    act(() => void vi.advanceTimersByTime(HOLD_MS + 50));
    fireEvent.keyUp(btn, { key: ' ' });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('uses a confirm step instead of holding under reduced motion', () => {
    const mm = vi
      .spyOn(window, 'matchMedia')
      .mockImplementation((q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener: () => {}, removeEventListener: () => {} }) as unknown as MediaQueryList);
    const onConfirm = vi.fn();
    render(
      <HoldButton onConfirm={onConfirm} confirmLabel="Na pewno">
        Zatwierdź
      </HoldButton>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Zatwierdź' }));
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Na pewno' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    mm.mockRestore();
  });
});

describe('ApprovalCard', () => {
  it('approves a low-risk call with one click', async () => {
    wrap(<ApprovalCard approval={base} inChat />);
    expect(screen.getByText('Polecenie w terminalu')).toBeTruthy();
    expect(screen.queryByRole('list', { name: /ryzyk/i })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Zatwierdź' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/approvals/ap1', { decision: 'approve' }, approvalDecisionResponseSchema));
  });

  it('says that a question is hidden from a viewer without content access', () => {
    wrap(<ApprovalCard approval={{ ...base, kind: 'request', tool: null, title: '', input: null, detail: '' }} />);
    expect(screen.getByText('Pytanie widoczne tylko dla uczestników uruchomienia')).toBeTruthy();
  });

  it('shows a shell command in its own mono well, the primary after Reject and Always allow (v2)', () => {
    wrap(<ApprovalCard approval={risky} inChat />);
    const well = screen.getByText('git push --force origin main');
    expect(well.className).toContain('font-mono');
    const buttons = screen.getAllByRole('button').map((b) => b.textContent ?? '');
    expect(buttons.findIndex((b) => b.includes('Odrzuć'))).toBeLessThan(buttons.findIndex((b) => /Przytrzymaj/.test(b)));
  });

  it('shows risk chips and asks for press-and-hold on high risk', () => {
    wrap(<ApprovalCard approval={risky} inChat />);
    const chips = screen.getByRole('list', { name: 'Wysokie ryzyko' });
    expect(chips.textContent).toContain('produkcja');
    expect(chips.textContent).toContain('nieodwracalne');
    expect(chips.textContent).toContain('wychodzi poza firmę');
    expect(screen.queryByRole('button', { name: 'Zatwierdź' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Przytrzymaj, aby zatwierdzić/ }));
    expect(post).not.toHaveBeenCalled();
  });

  it('rejects with a reason that becomes a lesson (or not)', async () => {
    wrap(<ApprovalCard approval={base} inChat />);
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć…' }));
    fireEvent.change(screen.getByLabelText(/Powód odmowy/), { target: { value: 'Nie listuj katalogu domowego' } });
    expect(await screen.findByText(/W pamięci agenta, wspólnej dla zespołu/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/approvals/ap1', { decision: 'reject', comment: 'Nie listuj katalogu domowego' }, approvalDecisionResponseSchema));

    cleanup();
    post.mockClear();
    wrap(<ApprovalCard approval={base} inChat />);
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć…' }));
    fireEvent.change(screen.getByLabelText(/Powód odmowy/), { target: { value: 'Nie' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /Zapamiętaj jako lekcję/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Odrzuć' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/approvals/ap1', { decision: 'reject', comment: 'Nie', lesson: false }, approvalDecisionResponseSchema));
  });

  it('shows only the status to people who may not decide', () => {
    session = { user: { id: 'u2' }, org: { id: 'o1' }, admin: false };
    wrap(<ApprovalCard approval={risky} inChat />);
    expect(screen.queryByRole('button', { name: /Zatwierdź|Odrzuć/ })).toBeNull();
    expect(screen.getByText(/Czeka na decyzję osoby/)).toBeTruthy();
    expect(screen.getByRole('list', { name: 'Wysokie ryzyko' })).toBeTruthy();
  });

  it('collapses to a one-line outcome once decided', () => {
    wrap(<ApprovalCard approval={{ ...base, status: 'rejected', decidedBy: 'u1', comment: 'Za wcześnie', decidedAt: new Date().toISOString() }} inChat />);
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText(/Odrzucono/).closest('p')!.textContent).toContain('powód: Za wcześnie');
  });
});

describe('chat approvals', () => {
  const msg = { author: { kind: 'agent' as const, id: 'ag1' }, metadata: { inReplyTo: 'm1' } };
  const inChannel = (a: AgentApproval, trigger: string) => ({ ...a, chat: { channelId: 'c1', threadId: null, triggerMessageId: trigger, conversationId: null } });

  it('belong to the agent reply to the same trigger', () => {
    const list = [inChannel(base, 'm1'), inChannel({ ...base, id: 'x', agentId: 'other' }, 'm1'), inChannel({ ...base, id: 'y' }, 'm2'), { ...base, id: 'z', runId: 'r9' }];
    expect(approvalsForMessage(list, msg).map((a) => a.id)).toEqual(['ap1']);
    expect(approvalsForMessage(list, { ...msg, metadata: { runId: 'r9' } }).map((a) => a.id)).toEqual(['z']);
    expect(approvalsForMessage(list, { author: { kind: 'user', id: 'u1' }, metadata: { inReplyTo: 'm1' } })).toEqual([]);
  });

  it('renders the cards under the agent reply in the conversation', async () => {
    get.mockImplementation(async (url: string) => (url === '/api/agents' ? { agents } : { approvals: [inChannel(risky, 'm1')] }));
    wrap(<ChatApprovals messageId="reply" channelId="c1" threadId={null} author={msg.author} metadata={msg.metadata} streaming />);
    expect(await screen.findByText('Run command: git push --force')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/agents/approvals/channel/c1', agentApprovalsResponseSchema);
  });

  it('names tools in plain language', () => {
    expect(toolLabel('WebFetch')).toBe('Pobranie strony z internetu');
    expect(toolLabel('mcp__hive__create_task')).toBe('Hive5: create task');
    expect(toolLabel('mcp__github__create_pr')).toBe('github: create pr');
  });
});
