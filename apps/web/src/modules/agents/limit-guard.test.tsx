import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ChainBrake, LimitPause } from '@hive/contracts';

const post = vi.fn();
const get = vi.fn();
const put = vi.fn();
let session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: false };
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a), put: (...a: unknown[]) => put(...a) },
  useSession: () => ({ user: session.user, org: session.org, hasRole: (r: string) => r === 'admin' && session.admin }),
  useWsEvent: () => {},
  useServerCapability: () => undefined,
  HandoffDialog: ({ onSent }: { onSent?: (h: { id: string }) => void }) => (
    <button type="button" onClick={() => onSent?.({ id: '33333333-3333-4333-8333-333333333333' })}>
      wyślij zlecenie
    </button>
  ),
}));

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, search, className }: { children: React.ReactNode; search?: { tab?: string }; className?: string }) => (
    <a href={`/settings?tab=${search?.tab ?? ''}`} className={className}>
      {children}
    </a>
  ),
}));

import { chainCostLine, ChainBrakeCard, ChainBrakePanel, ChannelChainBrakeRow, limitCardsFor, limitNoticeRef, LimitPauseCard, pauseLimitLine } from './limit-guard';

const now = Date.parse('2026-11-28T12:00:00Z');
const pause: LimitPause = {
  id: 'p1',
  reason: 'limit',
  runId: 'r1',
  agentId: 'ag1',
  agentName: 'Pracuś',
  orgId: 'o1',
  payerId: 'u1',
  payerName: 'Ala',
  actingUserId: 'u1',
  windowId: 'five_hour',
  windowLabel: 'Sesja (5 godzin)',
  usedPercent: 96,
  resetsAt: new Date(now + (2 * 60 + 10) * 60_000).toISOString(),
  status: 'pending',
  resumeAt: null,
  decidedBy: null,
  decidedAt: null,
  createdAt: new Date(now - 60_000).toISOString(),
  title: 'Wzmianka w #ogolny: przejrzyj repo',
  chat: { channelId: 'c1', threadId: null, triggerMessageId: 'm0', conversationId: null },
};
const brake: ChainBrake = {
  id: 'b1',
  orgId: 'o1',
  channelId: 'c1',
  channelName: 'ogolny',
  chainId: 'm0',
  payerId: 'u1',
  payerName: 'Ala',
  status: 'pending',
  reason: 'runs',
  provider: 'claude',
  runCount: 6,
  allowedRuns: 6,
  percentUsed: 9,
  allowedPercent: 15,
  payerFiveHourPercent: 38,
  costUsd: 0.42,
  steps: [
    { runId: 'r1', agentId: 'ag1', agentName: 'Pracuś', calledBy: { kind: 'user', id: 'u1', name: 'Ala' }, status: 'succeeded', costUsd: 0.1 },
    { runId: 'r2', agentId: 'ag2', agentName: 'Pomocnik', calledBy: { kind: 'agent', id: 'ag1', name: 'Pracuś' }, status: 'succeeded', costUsd: 0.32 },
  ],
  triggerMessageId: 'm9',
  pendingAgentIds: ['ag1'],
  pendingAgentNames: ['Pracuś'],
  grant: 6,
  decidedBy: null,
  decidedAt: null,
  createdAt: new Date(now).toISOString(),
};

const wrap = (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
};

beforeEach(() => {
  session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: false };
  post.mockImplementation(async () => ({}));
});
afterEach(() => {
  cleanup();
  post.mockReset();
  get.mockReset();
});

describe('limit guard helpers', () => {
  it('describes what is left of the window and when it renews', () => {
    expect(pauseLimitLine(pause, now)).toMatch(/^Sesja \(5 godzin\): zostało 4% · odnowi się dziś \d\d:\d\d \(za 2 h 10 min\)$/);
    expect(pauseLimitLine({ ...pause, resetsAt: null }, now)).toBe('Sesja (5 godzin): zostało 4% · czas odnowienia nieznany');
    expect(chainCostLine(brake)).toBe('koszt dotąd $0,42 · 9% okna 5 h Claude (próg 15%) · 6 z 6 przebiegów');
    // no reading at the chain's start: the payer's window now, or a clear "no data"
    expect(chainCostLine({ ...brake, percentUsed: null })).toBe('koszt dotąd $0,42 · okno 5 h Claude: 38% użyte (udziału łańcucha nie zmierzono) · 6 z 6 przebiegów');
    expect(chainCostLine({ ...brake, percentUsed: null, payerFiveHourPercent: null })).toBe('koszt dotąd $0,42 · limit Claude: nieznane · 6 z 6 przebiegów');
    // PLQ-440: a Codex agent's turn reports the payer's Codex window; an unknown one stays unknown
    expect(chainCostLine({ ...brake, provider: 'codex', percentUsed: 17 })).toBe('koszt dotąd $0,42 · 17% okna 5 h Codex (próg 15%) · 6 z 6 przebiegów');
    expect(chainCostLine({ ...brake, provider: 'codex', percentUsed: null, payerFiveHourPercent: null })).toBe('koszt dotąd $0,42 · limit Codex: nieznane · 6 z 6 przebiegów');
  });

  it('recognises its own notices in the Notice Island', () => {
    const P = '11111111-1111-4111-8111-111111111111';
    expect(limitNoticeRef({ kind: 'decision', link: `/chat/c1?limitPause=${P}` })).toEqual({ kind: 'pause', id: P });
    expect(limitNoticeRef({ kind: 'approval', link: `/agents/runs/r1?limitPause=${P}` })).toEqual({ kind: 'pause', id: P });
    expect(limitNoticeRef({ kind: 'decision', link: `/chat/c1?chainBrake=${P}` })).toEqual({ kind: 'brake', id: P });
    expect(limitNoticeRef({ kind: 'approval', link: `/workflows/runs/w1?flowBudget=${P}` })).toEqual({ kind: 'flow', id: P });
    expect(limitNoticeRef({ kind: 'approval', link: '/agents/runs/r1' })).toBeNull();
    expect(limitNoticeRef({ kind: 'mention', link: `/chat/c1?limitPause=${P}` })).toBeNull();
  });

  it('puts the pause of the run under its reply and the brake under the reply that called the agents', () => {
    const reply = { messageId: 'm9', author: { kind: 'agent' as const, id: 'ag1' }, metadata: { runId: 'r1' } };
    expect(limitCardsFor(reply, [pause, { ...pause, id: 'p2', runId: 'other' }], [brake])).toEqual({ pauses: [pause], brakes: [brake] });
    expect(limitCardsFor({ ...reply, author: { kind: 'user', id: 'u1' } }, [pause], [brake])).toEqual({ pauses: [], brakes: [] });
  });
});

describe('flow budget card (PLQ-561 PR 7)', () => {
  const flowPause: LimitPause = {
    ...pause,
    reason: 'flow_budget',
    windowId: 'flow_budget',
    windowLabel: 'Flow budget',
    usedPercent: 0,
    resetsAt: null,
    payerId: 'u2',
    payerName: 'Bartek',
    flowBudget: { flowId: 'f1', stop: { hits: [{ limit: 'decisions', provider: null, used: 20, allowed: 20 }], grant: 10, at: new Date(now).toISOString() } },
  };

  it('the payer continues with a larger budget or ends the flow', async () => {
    session = { user: { id: 'u2' }, org: { id: 'o1' }, admin: false };
    wrap(<LimitPauseCard pause={flowPause} inChat />);
    expect(screen.getByText('Flow osiągnął budżet')).toBeTruthy();
    expect(screen.getByText('Decyzje agentów, których nikt nie przejrzał: 20 (budżet 20)')).toBeTruthy();
    expect(screen.getByText('Czeka na Ciebie')).toBeTruthy();
    // no "Resume after renewal" or "Hand off…" on a budget stop
    expect(screen.queryByText('Wznów po odnowieniu')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Kontynuuj \(\+10\)/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/limit-pauses/p1/decide', { action: 'continue' }));
    fireEvent.click(screen.getByRole('button', { name: /Zakończ/ }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/limit-pauses/p1/decide', { action: 'cancel' }));
  });

  it('the person behind the run who does not pay only sees who decides', () => {
    wrap(<LimitPauseCard pause={flowPause} />);
    expect(screen.getByText('Czeka na decyzję')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Kontynuuj/ })).toBeNull();
    expect(screen.getByText('Decyduje Bartek albo administrator.')).toBeTruthy();
  });

  it('a limit at its maximum leaves only "End"', () => {
    session = { user: { id: 'u1' }, org: { id: 'o1' }, admin: true };
    const week = { ...flowPause, flowBudget: { flowId: 'f1', stop: { hits: [{ limit: 'duration' as const, provider: null, used: 168, allowed: 168 }], grant: 0, at: flowPause.createdAt } } };
    wrap(<LimitPauseCard pause={week} />);
    expect(screen.getByText('Ten limit jest na maksimum: flow można tylko zakończyć.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Kontynuuj/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Zakończ/ })).toBeTruthy();
  });
});

describe('LimitPauseCard', () => {
  it('waits for the person with four ways forward; „Zleć wykonanie…” marks the pause handed off', async () => {
    wrap(<LimitPauseCard pause={pause} inChat />);
    expect(screen.getByText('Wstrzymano przy 95% limitu')).toBeTruthy();
    expect(screen.getByText('Czeka na Ciebie')).toBeTruthy();
    for (const label of ['Kontynuuj teraz', 'Zleć wykonanie…', 'Wznów po odnowieniu', 'Anuluj']) expect(screen.getByRole('button', { name: label })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Kontynuuj teraz' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/limit-pauses/p1/decide', { action: 'continue' }));
    fireEvent.click(screen.getByRole('button', { name: 'Zleć wykonanie…' }));
    fireEvent.click(screen.getByRole('button', { name: 'wyślij zlecenie' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/limit-pauses/p1/decide', { action: 'handed_off', handoffId: '33333333-3333-4333-8333-333333333333' }));
  });

  it('a scheduled pause shows when it resumes; others only see who decides; decided ones shrink to a line', () => {
    const { rerender } = wrap(<LimitPauseCard pause={{ ...pause, status: 'scheduled', resumeAt: pause.resetsAt }} />);
    expect(screen.getByText(/Wznowi się/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Wznów po odnowieniu' })).toBeNull();
    session = { user: { id: 'u9' }, org: { id: 'o1' }, admin: false };
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <LimitPauseCard pause={pause} />
      </QueryClientProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Kontynuuj teraz' })).toBeNull();
    expect(screen.getByText('Czeka na decyzję')).toBeTruthy();
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <LimitPauseCard pause={{ ...pause, status: 'handed_off' }} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Przekazano do wykonania innej osobie/)).toBeTruthy();
  });

  it('a run a restart interrupted waits for „Kontynuuj” (or „Anuluj”) and nothing else', async () => {
    const restart: LimitPause = { ...pause, reason: 'restart', windowId: 'restart', windowLabel: 'Restart', usedPercent: 0, resetsAt: null };
    const { rerender } = wrap(<LimitPauseCard pause={restart} inChat />);
    expect(screen.getByText('Przerwane przez restart')).toBeTruthy();
    expect(screen.queryByText(/zostało/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zleć wykonanie…' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Wznów po odnowieniu' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Kontynuuj' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/limit-pauses/p1/decide', { action: 'continue' }));
    rerender(
      <QueryClientProvider client={new QueryClient()}>
        <LimitPauseCard pause={{ ...restart, status: 'continued' }} />
      </QueryClientProvider>,
    );
    expect(screen.getByText(/Kontynuowano po restarcie/)).toBeTruthy();
  });
});

describe('ChainBrakeCard', () => {
  it('shows who called whom, the cost, and continues with +N', async () => {
    wrap(<ChainBrakeCard brake={brake} inChat />);
    expect(screen.getByText('Agenty rozmawiają ze sobą od 6 kroków: kontynuować?')).toBeTruthy();
    const chain = screen.getByRole('list', { name: 'Kto kogo wywołał' });
    expect(chain.textContent).toContain('AlaPracuś');
    expect(chain.textContent).toContain('PracuśPomocnik');
    expect(chain.textContent).toContain('czeka');
    fireEvent.click(screen.getByRole('button', { name: 'Kontynuuj (+6)' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/chain-brakes/b1/decide', { action: 'continue' }));
  });
});

describe('ChannelChainBrakeRow (PLQ-601)', () => {
  const settings = {
    org: { maxRuns: 6, maxFiveHourPercent: 15 },
    orgIsDefault: true,
    channels: [{ channelId: 'c2', channelName: 'nocne', limits: { maxRuns: 3, maxFiveHourPercent: 5 } }],
  };
  beforeEach(() => get.mockResolvedValue({ settings }));
  afterEach(() => {
    cleanup();
    get.mockReset();
    session = { ...session, admin: false };
  });

  it('shows the organization setting read-only; admins get the link to Settings → Chain brake', async () => {
    session = { ...session, admin: true };
    wrap(<ChannelChainBrakeRow channelId="c1" channelName="ogolny" canWrite archived={false} />);
    expect(await screen.findByText('Ustawienie organizacji')).toBeTruthy();
    expect(screen.getByText('6 przebiegów · 15% okna 5 h')).toBeTruthy();
    expect(get).toHaveBeenCalledWith('/api/agents/chain-settings');
    expect(screen.getByRole('link', { name: 'Zmień w Ustawieniach → Hamulec łańcucha agentów' }).getAttribute('href')).toBe('/settings?tab=agents-chain-brake');
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('spinbutton')).toBeNull();
  });

  it("shows the channel's exception; members see who changes it, without a link", async () => {
    wrap(<ChannelChainBrakeRow channelId="c2" channelName="nocne" canWrite archived={false} />);
    expect(await screen.findByText('Wyjątek kanału')).toBeTruthy();
    expect(screen.getByText('3 przebiegów · 5% okna 5 h')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByRole('region', { name: 'Hamulec łańcucha agentów' }).textContent).toContain('Zmienia to administrator w Ustawieniach → Hamulec łańcucha agentów.');
  });

  it('renders nothing for an archived channel', () => {
    const { container } = wrap(<ChannelChainBrakeRow channelId="c1" channelName="ogolny" canWrite={false} archived />);
    expect(container.textContent).toBe('');
    expect(get).not.toHaveBeenCalled();
  });
});

describe('Settings → Chain brake (PLQ-601)', () => {
  const settings = {
    org: { maxRuns: 6, maxFiveHourPercent: 15 },
    orgIsDefault: true,
    channels: [{ channelId: 'c2', channelName: 'nocne', limits: { maxRuns: 3, maxFiveHourPercent: 5 } }],
  };
  beforeEach(() => {
    get.mockImplementation(async (url: string) => (url === '/api/chat/channels' ? { channels: [{ id: 'c3', name: 'dzienne', kind: 'public' }] } : { settings }));
    put.mockImplementation(async () => ({ settings }));
  });
  afterEach(() => {
    cleanup();
    get.mockReset();
    put.mockReset();
  });

  it('lists the channel exceptions as a grouped list and adds one in a dialog form (D63)', async () => {
    wrap(<ChainBrakePanel />);
    const list = await screen.findByRole('list', { name: 'Wyjątki dla kanałów' });
    expect(list.hasAttribute('data-list-group')).toBe(true);
    expect(within(list).getByText('nocne')).toBeTruthy();
    expect(within(list).getByText('3 przebiegów · 5% okna 5 h')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Dodaj wyjątek' }));
    const dialog = screen.getByRole('dialog', { name: 'Dodaj wyjątek' });
    const submit = within(dialog).getByRole('button', { name: 'Dodaj wyjątek' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    fireEvent.change(await within(dialog).findByRole('combobox'), { target: { value: 'c3' } });
    expect(submit.disabled).toBe(false);
    fireEvent.submit(within(dialog).getByRole('form', { name: 'Dodaj wyjątek' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/agents/chain-settings', { channels: [{ channelId: 'c3', limits: { maxRuns: 6, maxFiveHourPercent: 15 } }] }));
  });
});
