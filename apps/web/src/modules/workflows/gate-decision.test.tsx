import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { approvalsMissing, celebrationFor, gateDecisionState, gateSummary, voteFeedback, waitingOn } from './gate-decision';
import { workflowsMessages } from './messages';
import { edgeLabel } from './graph-utils';
import { localizeLog } from './meta';
import type { Approval, GateCard, PendingApproval, RunDetail } from './types';

const decideMock = vi.fn();
vi.mock('./api', () => ({
  useDecideGate: () => ({ mutateAsync: decideMock, isPending: false }),
  useSetGateCriterion: () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false }),
  useRefreshGate: () => ({ mutateAsync: vi.fn(async () => ({})), isPending: false }),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')),
  useSession: () => ({ user: { id: 'ala' }, hasRole: () => false }),
}));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children, className }: { children: unknown; className?: string }) => <a className={className}>{children as never}</a> }));
const toastMock = vi.hoisted(() => ({ success: vi.fn(), info: vi.fn(), error: vi.fn() }));
vi.mock('@/ui', async (orig) => ({ ...(await orig<typeof import('@/ui')>()), toast: toastMock }));

const { GateDecisionCard } = await import('./GateDecision');
const { ApprovalCard } = await import('./WorkflowsPage');

const names: Record<string, string> = { ala: 'Ala Smoke', bartek: 'Bartek Smoke', cezary: 'Cezary Smoke' };
const memberName = (id: string) => names[id] ?? 'Użytkownik';

function card(counted: string[], extra: GateCard['requirements'] = []): GateCard {
  return {
    satisfied: false,
    evaluatedAt: '2026-11-27T10:00:00.000Z',
    countedApproverIds: counted,
    requirements: [
      { id: 'no_agent_substitute', kind: 'no_agent_substitute', label: 'Brak akceptacji agenta zamiast człowieka', source: 'org', state: 'met' },
      { id: 'approvers', kind: 'min_approvals', label: 'Akceptacja wszystkich wyznaczonych osób (3)', source: 'workflow', state: counted.length >= 3 ? 'met' : 'pending' },
      ...extra,
    ],
  };
}

function gate(over: Partial<Approval> = {}): Approval {
  return {
    id: 'g1',
    runId: 'r1',
    stepId: 's1',
    orgId: 'o1',
    nodeId: 'gate',
    title: 'Akceptacja wydania',
    criteria: '',
    approverIds: ['ala', 'bartek', 'cezary'],
    mode: 'all',
    requiredArtifacts: [],
    status: 'pending',
    decisions: [],
    decidedBy: null,
    comment: null,
    createdAt: '2026-11-27T10:00:00.000Z',
    decidedAt: null,
    card: card([]),
    ...over,
  };
}

const vote = (userId: string) => ({ userId, decision: 'approve' as const, comment: null, at: '2026-11-27T10:05:00.000Z' });

function detail(a: Approval, over: Partial<RunDetail> = {}): RunDetail {
  return {
    run: { id: 'r1', status: 'blocked', steps: [], error: null, workflowName: 'Wydanie', edgeStates: {}, context: {} } as unknown as RunDetail['run'],
    graph: { nodes: [], edges: [] },
    approvals: [a],
    artifacts: [],
    workflow: null,
    gateAccess: { g1: { canDecide: true, canApprove: true, reason: null } },
    ...over,
  };
}

afterEach(() => {
  cleanup();
  decideMock.mockReset();
  Object.values(toastMock).forEach((m) => m.mockReset());
});

describe('gate decision logic', () => {
  it('decides who may vote and why approving is blocked', () => {
    const viewer = { userId: 'ala', isAdmin: false };
    const base = { access: undefined, artifactNames: [], viewer, current: true };
    expect(gateDecisionState({ ...base, approval: gate() }).mayDecide).toBe(true);
    expect(gateDecisionState({ ...base, approval: gate({ decisions: [vote('ala')] }) }).mayDecide).toBe(false);
    expect(gateDecisionState({ ...base, approval: gate(), current: false }).mayDecide).toBe(false);
    expect(gateDecisionState({ ...base, approval: gate({ status: 'approved' }) }).mayDecide).toBe(false);
    expect(gateDecisionState({ ...base, approval: gate(), viewer: { userId: 'zoe', isAdmin: false } }).mayDecide).toBe(false);
    const art = gateDecisionState({ ...base, approval: gate({ requiredArtifacts: ['changelog'] }) });
    expect(art.missingArtifacts).toEqual(['changelog']);
    expect(art.blockReason).toContain('Brakuje artefaktów: changelog');
    expect(gateDecisionState({ ...base, approval: gate({ requiredArtifacts: ['changelog'] }), artifactNames: ['changelog'] }).blockReason).toBeNull();
    // the server's answer wins
    expect(gateDecisionState({ ...base, approval: gate(), access: { canDecide: true, canApprove: false, reason: 'Jesteś autorem pracy' } }).blockReason).toBe('Jesteś autorem pracy');
  });

  it('knows who the gate still waits for', () => {
    const a = gate({ decisions: [vote('ala')], card: card(['ala']) });
    expect(approvalsMissing(a)).toBe(2);
    expect(waitingOn(a)).toEqual(['bartek', 'cezary']);
    expect(gateSummary(a, memberName)).toEqual({ progress: '1 z 2 wymagań spełnione', waiting: 'czeka na: Bartek, Cezary' });
    expect(gateSummary(gate(), memberName, 'ala').waiting).toBe('potrzebny Twój głos · czekają też: Bartek, Cezary');
    expect(gateSummary(gate({ decisions: [vote('bartek'), vote('cezary')], card: card(['bartek', 'cezary']) }), memberName, 'ala').waiting).toBe('potrzebny Twój głos');
    const any = gate({ mode: 'any', minApprovals: 2, decisions: [vote('ala')], card: card(['ala']) });
    expect(approvalsMissing(any)).toBe(1);
    expect(approvalsMissing(gate({ card: card(['ala', 'bartek', 'cezary']) }))).toBe(0);
    expect(waitingOn(gate({ status: 'approved' }))).toEqual([]);
  });

  it('tells the truth after a vote', () => {
    expect(voteFeedback('approve', gate({ status: 'approved' }), memberName)).toMatchObject({ tone: 'success', title: 'Bramka przepuszczona' });
    const more = voteFeedback('approve', gate({ decisions: [vote('ala'), vote('bartek')], card: card(['ala', 'bartek']) }), memberName);
    expect(more.title).toBe('Twój głos zapisany');
    expect(more.description).toContain('czeka jeszcze na 1 osobę (Cezary)');
    const reqs = voteFeedback(
      'approve',
      gate({ card: card(['ala', 'bartek', 'cezary'], [{ id: 'criteria:c1', kind: 'criteria', label: 'Testy', source: 'workflow', state: 'pending' }]) }),
      memberName,
    );
    expect(reqs.description).toContain('brakuje jeszcze: 1 wymaganie na karcie');
    expect(voteFeedback('reject', gate({ status: 'rejected' })).title).toBe('Bramka odrzucona');
    expect([1, 3, 12, 22].map((count) => workflowsMessages.t('gate.people', { count }))).toEqual(['1 osobę', '3 osoby', '12 osób', '22 osoby']);
  });

  it('celebrates only a gate that opens or a run that finishes', () => {
    const snap = (runStatus: RunDetail['run']['status'], g: Approval['status']) => ({ runStatus, gates: { g1: g } });
    expect(celebrationFor(null, snap('succeeded', 'approved'))).toBeNull(); // first load
    expect(celebrationFor(snap('blocked', 'pending'), snap('blocked', 'pending'))).toBeNull(); // a vote that only counted
    expect(celebrationFor(snap('blocked', 'pending'), snap('running', 'approved'))).toBe('gate-opened');
    expect(celebrationFor(snap('running', 'approved'), snap('succeeded', 'approved'))).toBe('run-succeeded');
    expect(celebrationFor(snap('blocked', 'pending'), snap('blocked', 'rejected'))).toBeNull();
  });
});

describe('run page text', () => {
  it('shows log times in local time', () => {
    const out = localizeLog('[23:59:58] start\n[00:00:03] koniec\nbez czasu', '2026-11-27T23:59:58.000Z');
    const local = (iso: string) => new Date(iso).toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    expect(out).toBe(`[${local('2026-11-27T23:59:58.000Z')}] start\n[${local('2026-11-28T00:00:03.000Z')}] koniec\nbez czasu`);
    expect(localizeLog('[10:00:00] x', null)).toBe('[10:00:00] x');
  });

  it('labels catalog edges in Polish', () => {
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', condition: 'false', label: 'request changes' }, 'condition')).toBe('Do poprawy');
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', condition: 'true', label: 'passed' }, 'condition')).toBe('Zaliczone');
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', condition: 'false', label: 'failed' }, 'condition')).toBe('Niezaliczone');
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', condition: 'true', label: 'approve' }, 'condition')).toBe('Akceptacja');
    expect(edgeLabel({ id: 'e', source: 'a', target: 'b', label: 'Własna etykieta' }, 'condition')).toBe('Własna etykieta');
  });
});

describe('GateDecisionCard', () => {
  beforeEach(() => {
    decideMock.mockImplementation(async () => detail(gate({ decisions: [vote('ala')], card: card(['ala']) })));
  });

  it('approves with ⌘↵ / Ctrl+↵ and reports what the vote did', async () => {
    const a = gate();
    render(
      <GateDecisionCard
        detail={detail(a)}
        approval={a}
        catalog={{ members: Object.entries(names).map(([id, name]) => ({ id, name, email: '', avatarUrl: null, role: 'member' })), agents: [], actions: [] }}
        current
      />,
    );
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true, ctrlKey: true });
    expect(decideMock).not.toHaveBeenCalled(); // both modifiers: not our shortcut
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(decideMock).toHaveBeenCalledTimes(1));
    expect(decideMock.mock.calls[0]![0]).toMatchObject({ nodeId: 'gate', decision: 'approve' });
    await waitFor(() => expect(toastMock.info).toHaveBeenCalled());
    expect(toastMock.info.mock.calls[0]![0]).toBe('Twój głos zapisany');
    expect(toastMock.info.mock.calls[0]![1].description).toContain('czeka jeszcze na 2 osoby (Bartek, Cezary)');
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('R starts a rejection, never while typing; rejecting needs a comment', async () => {
    const a = gate();
    render(<GateDecisionCard detail={detail(a)} approval={a} catalog={undefined} current />);
    const outside = document.createElement('input');
    document.body.append(outside);
    fireEvent.keyDown(outside, { key: 'r' });
    expect(screen.queryByPlaceholderText('Co trzeba poprawić? (wymagane)')).toBeNull();
    fireEvent.keyDown(outside, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(outside, { key: 'Enter', metaKey: true });
    expect(decideMock).not.toHaveBeenCalled();
    outside.remove();

    fireEvent.keyDown(window, { key: 'r' });
    const box = await screen.findByPlaceholderText('Co trzeba poprawić? (wymagane)');
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    expect(decideMock).not.toHaveBeenCalled(); // no comment yet
    fireEvent.change(box, { target: { value: 'Brak changelogu' } });
    fireEvent.keyDown(box, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(box, { key: 'Enter', metaKey: true });
    await waitFor(() => expect(decideMock).toHaveBeenCalled());
    expect(decideMock.mock.calls[0]![0]).toMatchObject({ decision: 'reject', comment: 'Brak changelogu' });
  });

  it('does not approve by keyboard past missing artifacts', () => {
    const a = gate({ requiredArtifacts: ['changelog'] });
    render(<GateDecisionCard detail={detail(a, { gateAccess: {} })} approval={a} catalog={undefined} current />);
    expect(screen.getByText(/Brakuje artefaktów: changelog/)).toBeTruthy();
    fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
    expect(decideMock).not.toHaveBeenCalled();
    expect((screen.getByRole('button', { name: /Zatwierdź/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('is the quiet card: a pending gate waits for a person (amber chip), no fill (D15, D70)', () => {
    const a = gate();
    render(<GateDecisionCard detail={detail(a)} approval={a} catalog={undefined} current />);
    const card = screen.getByTestId('gate-decision');
    expect(card.className).toContain('card-quiet');
    expect(card.className).not.toMatch(/\bbg-/);
    expect(card.querySelector('[data-tone="waiting"]')).not.toBeNull();
  });
});

describe('ApprovalCard (To approve)', () => {
  it('summarises and sends the decision to the gate card, no one-click approve', () => {
    const a = {
      ...gate({ decisions: [vote('ala')], card: card(['ala'], [{ id: 'artifact:changelog', kind: 'required_artifact', label: 'Artefakt: changelog', source: 'workflow', state: 'pending' }]) }),
      workflowName: 'Wydanie',
      workflowId: 'w1',
      taskId: null,
      projectId: null,
    } as PendingApproval;
    render(<ApprovalCard approval={a} memberName={memberName} />);
    expect(screen.getByText('1 z 3 wymagań spełnione')).toBeTruthy();
    expect(screen.getByText('czeka na: Bartek, Cezary')).toBeTruthy();
    expect(screen.getByText('Artefakt: changelog')).toBeTruthy();
    expect(screen.getByText('Otwórz i zdecyduj')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Zatwierdź/ })).toBeNull();
  });
});
