import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { DocumentReview, WorkflowNode } from '@hive/contracts';
import type { Approval, RunDetail, RunStep } from '../types';

const get = vi.fn();
const post = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/shell')),
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args) },
  useWsEvent: () => {},
  useSession: () => ({ user: { id: 'me' }, org: { id: 'org' }, hasRole: () => false }),
}));

const { StepActions } = await import('../run/StepActions');

const REVIEW: DocumentReview = {
  runId: 'r1',
  artifactId: 'doc2',
  title: 'PRD: faktury',
  version: 2,
  questions: [
    {
      key: '0:Q-1',
      id: 'Q-1',
      text: 'Kto wybiera język?',
      why: 'Zmienia formularz.',
      options: [
        { text: 'Kraj klienta', suggested: true },
        { text: 'Klient', suggested: false },
      ],
    },
    { key: '1:', id: null, text: 'Jaki jest limit?', why: null, options: [] },
  ],
  moreQuestions: 0,
  since: { version: 1, decision: 'reject', comment: 'Niemiecki później', changes: [{ kind: 'changed', id: 'R-1', text: 'Dwa pliki', before: 'Jeden plik' }] },
  criteria: [{ key: 'AC-1:x', id: 'AC-1', text: 'Berlin dostaje oba pliki', ciCheck: null }],
  body: '# Faktury\n<img src=x onerror=alert(1)>',
};

const node: WorkflowNode = { id: 'gate', kind: 'approval', label: 'Wymagania', position: { x: 0, y: 0 }, config: {} };
const step = { id: 's1', nodeId: 'gate', status: 'blocked' } as RunStep;

function approval(over: Partial<Approval> = {}): Approval {
  return {
    id: 'g1',
    runId: 'r1',
    stepId: 's1',
    orgId: 'org',
    nodeId: 'gate',
    title: 'Wymagania',
    criteria: '',
    approverIds: ['me'],
    mode: 'any',
    requiredArtifacts: ['prd'],
    status: 'pending',
    decisions: [],
    decidedBy: null,
    comment: null,
    createdAt: '2026-12-29T10:00:00.000Z',
    decidedAt: null,
    ...over,
  };
}

function show(a: Approval = approval(), canDecide = true) {
  const detail = {
    run: { id: 'r1', status: 'blocked', steps: [step], context: {} } as unknown as RunDetail['run'],
    graph: { nodes: [node], edges: [] },
    approvals: [a],
    artifacts: [{ id: 'doc2', name: 'prd', title: 'PRD' }],
    workflow: null,
    gateAccess: { g1: { canDecide, canApprove: canDecide, reason: null } },
  } as unknown as RunDetail;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <StepActions detail={detail} node={node} step={step} current catalog={undefined} />
    </QueryClientProvider>,
  );
}

const approveByKeyboard = () => {
  fireEvent.keyDown(window, { key: 'Enter', ctrlKey: true });
  fireEvent.keyDown(window, { key: 'Enter', metaKey: true });
};
const sentBody = () => post.mock.calls[0]![1] as { decision: string; comment: string };

beforeEach(() => {
  get.mockResolvedValue({ review: REVIEW });
  post.mockResolvedValue({ approvals: [] });
});
afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
});

describe('a gate that waits on a requirements document', () => {
  it('opens with the questions, the changes, the criteria and the folded document, in this order', async () => {
    show();
    const review = await screen.findByTestId('document-review');
    const headings = within(review)
      .getAllByRole('heading')
      .map((h) => h.textContent);
    expect(headings.map((h) => h?.slice(0, 20))).toEqual(['Najpierw zdecyduj o ', 'Co się zmieniło od w', 'Po czym poznamy, że ', 'Cały dokumentPRD: fa']);
    expect((screen.getByRole('radio', { name: /Kraj klienta/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(review).getByText('Niemiecki później')).toBeTruthy();
    expect(within(review).getByText('Wcześniej: Jeden plik')).toBeTruthy();
    expect(review.querySelector('img')).toBeNull();
    expect(screen.getByRole('button', { name: /Cały dokument/ }).getAttribute('aria-expanded')).toBe('false');
  });

  it('asks once before approving with an open question, and then does not block', async () => {
    show();
    await screen.findByTestId('document-review');
    approveByKeyboard();
    expect(await screen.findByText('Zatwierdzić bez wszystkich odpowiedzi?')).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Zatwierdź mimo to' }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ decision: 'approve' });
    expect(sentBody().comment).toContain('Jaki jest limit?\nJeszcze bez odpowiedzi');
  });

  it('puts the chosen answers in the comment of an approval, after the words of the person', async () => {
    show();
    await screen.findByTestId('document-review');
    fireEvent.click(screen.getByRole('radio', { name: 'Klient' }));
    fireEvent.change(screen.getByLabelText('Twoja odpowiedź na: Jaki jest limit?'), { target: { value: '500 zł' } });
    fireEvent.change(screen.getByLabelText('Komentarz'), { target: { value: 'Dobra robota' } });
    fireEvent.keyDown(screen.getByLabelText('Komentarz'), { key: 'Enter', ctrlKey: true });
    fireEvent.keyDown(screen.getByLabelText('Komentarz'), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(sentBody().comment).toBe('Dobra robota\n\nOdpowiedzi na otwarte pytania:\n\nQ-1 Kto wybiera język?\nOdpowiedź: Klient\n\nJaki jest limit?\nOdpowiedź: 500 zł');
  });

  it('takes another answer than the options, and sends the document back with the answers alone', async () => {
    show();
    await screen.findByTestId('document-review');
    fireEvent.click(screen.getByRole('radio', { name: 'Inna odpowiedź' }));
    fireEvent.change(screen.getByLabelText('Twoja odpowiedź na: Kto wybiera język?'), { target: { value: 'Sprzedawca' } });
    fireEvent.click(screen.getByRole('button', { name: /^Odrzuć/ }));
    fireEvent.click(screen.getByRole('button', { name: /^Odrzuć/ }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    expect(sentBody()).toMatchObject({ decision: 'reject' });
    expect(sentBody().comment).toContain('Odpowiedź: Sprzedawca');
  });

  it('does not send the document back on suggestions that the person did not choose', async () => {
    show();
    await screen.findByTestId('document-review');
    fireEvent.click(screen.getByRole('button', { name: /^Odrzuć/ }));
    expect((screen.getByRole('button', { name: /^Odrzuć/ }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the questions but takes no answers from a person who cannot decide', async () => {
    show(approval(), false);
    await screen.findByTestId('document-review');
    expect(screen.getAllByRole('radio').every((r) => (r as HTMLInputElement).matches(':disabled'))).toBe(true);
  });

  it('asks for no document on a decided gate or on one without a document', () => {
    show(approval({ status: 'approved' }));
    cleanup();
    show(approval({ requiredArtifacts: [] }));
    expect(get).not.toHaveBeenCalled();
  });

  it('decides as before when the document is not a requirements document', async () => {
    get.mockResolvedValue({ review: null });
    show();
    await waitFor(() => expect(get).toHaveBeenCalled());
    await waitFor(() => {
      approveByKeyboard();
      expect(post).toHaveBeenCalled();
    });
    expect(sentBody()).toEqual({ nodeId: 'gate', decision: 'approve' });
  });
});
