import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { DashboardDecision, DiffComment, KeyChange, ResultReview, ReviewBrief, ReviewFlowStep, ReviewQueueItem, ReviewTalk } from '@hive/contracts';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const waiting = vi.fn((): Partial<DashboardDecision>[] => []);
const project = vi.fn((): { id: string } | null => null);
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/use-media-query')),
  ...(await vi.importActual<object>('@/lib/composer-tokens')),
  ...(await vi.importActual<object>('@/app/review-findings/ReviewFindingsPanel')),
  ...(await vi.importActual<object>('@/app/review-findings/messages')),
  useProviderNames: () => ({}),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, project: project(), hasRole: () => false }),
  useWsEvent: () => undefined,
  useBreadcrumbTail: () => undefined,
  useWaitingDecisions: () => waiting(),
  ModuleSlot: ({ name }: { name: string }) => <div data-testid={name} />,
  SidebarHeading: ({ children }: { children: ReactNode }) => <h3>{children}</h3>,
  SidebarDetailLink: ({ to, label }: { to: string; label: ReactNode }) => <a href={to}>{label}</a>,
}));
vi.mock('@tanstack/react-router', () => ({
  useParams: () => ({ reviewId: 'rev1' }),
  useRouterState: () => '/review',
  useNavigate: () => vi.fn(),
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));

const { ReviewPage } = await import('./ReviewPage');
const { ReviewQueuePage } = await import('./ReviewQueue');

const review = (over: Partial<ResultReview> = {}): ResultReview => ({
  id: 'rev1',
  orgId: 'o1',
  agentId: 'a1',
  agentName: 'Bee',
  taskId: null,
  projectId: null,
  branch: 'hive/1',
  baseSha: 'base',
  status: 'pending',
  latestVersion: 1,
  acceptedVersion: null,
  acceptedBy: null,
  acceptedAt: null,
  revisionRunId: null,
  merge: null,
  canDecide: true,
  canAccept: true,
  createdAt: '2026-12-29T10:00:00Z',
  updatedAt: '2026-12-29T10:00:00Z',
  versions: [
    {
      id: 'v1',
      version: 1,
      runId: 'run1',
      commitSha: 'c1',
      feedback: null,
      feedbackBy: null,
      files: [],
      additions: 3,
      deletions: 1,
      status: 'pending',
      decidedBy: null,
      decidedAt: null,
      createdAt: '2026-12-29T10:00:00Z',
    },
  ],
  ...over,
});
const key = (id: string, over: Partial<KeyChange> = {}): KeyChange => ({
  id,
  reasons: ['money'],
  hiddenLines: 0,
  isNew: true,
  checked: false,
  notes: [],
  file: {
    path: `src/${id}.ts`,
    oldPath: null,
    change: 'modified',
    additions: 1,
    deletions: 0,
    binary: false,
    tooLarge: false,
    hunks: [{ header: '@@ -1 +1 @@', oldStart: 1, newStart: 1, lines: [{ kind: 'add', oldNo: null, newNo: 1, text: `refund_${id}();` }] }],
  },
  ...over,
});
const brief = (over: Partial<ReviewBrief> = {}): ReviewBrief => ({
  reviewId: 'rev1',
  version: 1,
  since: null,
  keyChanges: [key('a')],
  routine: [{ group: 'tests', paths: ['src/x.test.ts'] }],
  changedSince: [],
  readingOrder: [],
  ruleProposal: null,
  truncated: false,
  ...over,
});

let state: { review: ResultReview; brief: ReviewBrief; comments: DiffComment[]; context: Record<string, unknown>; queue: ReviewQueueItem[]; talk: ReviewTalk };
beforeEach(() => {
  state = { review: review(), brief: brief(), comments: [], context: {}, queue: [], talk: { questions: [], opinions: [], flow: null, flowAsked: null } };
  get.mockImplementation(async (path: string) => {
    if (path.endsWith('/talk')) return state.talk;
    if (path === '/api/agents')
      return {
        agents: [
          { id: 'a1', name: 'Bee', slug: 'bee' },
          { id: 'a2', name: 'Ada', slug: 'ada' },
          { id: 'a3', name: 'Code Reviewer', slug: 'code-reviewer' },
        ],
      };
    if (path.endsWith('/diff')) return { diff: { reviewId: 'rev1', version: 1, against: null, files: [key('b').file, key('a').file], truncated: false } };
    if (path.endsWith('/queue')) return { items: state.queue };
    if (path.endsWith('/brief')) return { brief: state.brief };
    if (path.endsWith('/comments')) return { comments: state.comments };
    if (path.includes('/runs/')) return { run: { id: 'run1', prompt: 'Fix refunds', result: 'All done', context: state.context } };
    return { review: state.review };
  });
  put.mockResolvedValue({ keyChangeId: 'a', checked: true });
  post.mockImplementation(async (path: string) => (path.endsWith('/revise') ? { review: state.review, runId: 'run2' } : { review: { ...state.review, status: 'accepted' } }));
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});
const show = (node: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{node}</QueryClientProvider>);
const accepts = () => post.mock.calls.filter(([path]) => String(path).endsWith('/accept'));

describe('the Review page (PLQ-977)', () => {
  it('puts the key change first with its reason, and leaves the rest folded but reachable', async () => {
    show(<ReviewPage />);
    const card = await screen.findByTestId('key-change');
    expect(within(card).getByText('Pieniądze')).toBeTruthy();
    expect(within(card).getByText(/refund_a/)).toBeTruthy();
    expect(within(screen.getByTestId('review-verdict')).getByText('1 kluczowa zmiana do sprawdzenia')).toBeTruthy();
    expect(screen.queryByText('src/x.test.ts')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Testy/ }));
    expect(await screen.findByText('src/x.test.ts')).toBeTruthy();
  });

  it('asks before accepting with an unchecked key change, and accepts right away when all are checked', async () => {
    show(<ReviewPage />);
    await screen.findByTestId('key-change');
    fireEvent.click(screen.getByRole('button', { name: 'Przyjmij' }));
    expect(await screen.findByText('Przyjąć bez sprawdzenia wszystkiego?')).toBeTruthy();
    expect(accepts()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Przyjmij mimo to' }));
    await waitFor(() => expect(accepts()).toHaveLength(1));
    cleanup();

    show(<ReviewPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Jest dobrze' }));
    expect(await screen.findByText('Wszystkie kluczowe zmiany są sprawdzone')).toBeTruthy();
    expect(put).toHaveBeenCalledWith('/api/agents/reviews/rev1/marks', { keyChangeId: 'a', checked: true }, expect.anything());
    fireEvent.click(screen.getByRole('button', { name: 'Przyjmij' }));
    await waitFor(() => expect(accepts()).toHaveLength(2));
    expect(screen.queryByText('Przyjąć bez sprawdzenia wszystkiego?')).toBeNull();
  });

  it('shows only what is new after a revision, and everything on demand', async () => {
    state.review = review({ latestVersion: 2, versions: [review().versions[0]!, { ...review().versions[0]!, id: 'v2', version: 2, feedback: 'Limit it' }] });
    state.brief = brief({ version: 2, since: 1, keyChanges: [key('a', { isNew: false, checked: true }), key('b')] });
    show(<ReviewPage />);
    expect(await screen.findAllByTestId('key-change')).toHaveLength(1);
    expect(screen.getByText('Limit it')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'Wszystko' }));
    expect(screen.getAllByTestId('key-change')).toHaveLength(2);
  });

  it('sends the result back with my draft comments', async () => {
    state.comments = [
      {
        id: 'c1',
        runId: 'run1',
        reviewId: 'rev1',
        version: 1,
        path: 'src/a.ts',
        side: 'new',
        start: 1,
        end: 1,
        quote: 'x',
        body: 'Limit?',
        author: { id: 'u1', name: 'Ala' },
        state: 'draft',
        sentAt: null,
        sentVia: null,
        sentRunId: null,
        outdated: false,
        createdAt: '2026-12-29T10:00:00Z',
        updatedAt: '2026-12-29T10:00:00Z',
      },
    ];
    show(<ReviewPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Odeślij z 1 uwagą' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Odeślij' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rev1/revise', expect.objectContaining({ version: 1, feedback: '', commentIds: ['c1'] }), expect.anything()));
  });

  it('has no decision buttons for a workflow result (D7) and for a person who may not decide', async () => {
    state.context = { workflowRunId: 'w1' };
    show(<ReviewPage />);
    expect((await screen.findByRole('link', { name: 'Otwórz przebieg workflow' })).getAttribute('href')).toBe('/workflows/runs/$runId');
    expect(screen.queryByTestId('review-footer')).toBeNull();
    expect(screen.getByTestId('agents.review.evidence')).toBeTruthy();
    cleanup();

    state.context = {};
    state.review = review({ canDecide: false, canAccept: false });
    show(<ReviewPage />);
    await screen.findByTestId('key-change');
    expect(screen.queryByTestId('review-footer')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Jest dobrze' })).toBeNull();
  });
});

describe('talking about a result (PLQ-978)', () => {
  const question: ReviewTalk['questions'][number] = {
    id: 'q1',
    version: 1,
    path: 'src/a.ts',
    side: 'new',
    start: 1,
    end: 1,
    quote: 'refund_a();',
    body: 'Why no limit?',
    author: { id: 'u1', name: 'Ala' },
    runId: 'run9',
    status: 'succeeded',
    answer: 'Nobody asked for one.',
    createdAt: '2026-12-29T10:00:00Z',
  };
  const opinion: ReviewTalk['opinions'][number] = {
    id: 'o1',
    version: 1,
    agentId: 'a2',
    agentName: 'Ada',
    runId: 'run8',
    status: 'succeeded',
    summary: 'One surprise.',
    added: 1,
    elsewhere: [],
    createdAt: '2026-12-29T10:00:00Z',
  };

  it('asks the author from the card about its first changed line and shows the answer there', async () => {
    state.talk.questions = [question];
    show(<ReviewPage />);
    const card = await screen.findByTestId('key-change');
    expect(await within(card).findByText('Nobody asked for one.')).toBeTruthy();
    expect(within(card).getAllByTestId('review-question')).toHaveLength(1);
    fireEvent.click(within(card).getByRole('button', { name: 'Zapytaj o to' }));
    fireEvent.change(within(card).getByRole('textbox'), { target: { value: 'And tests?' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Zapytaj agenta' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/agents/reviews/rev1/questions',
        { path: 'src/a.ts', side: 'new', start: 1, end: 1, body: 'And tests?', version: 1, requestId: expect.any(String) },
        expect.anything(),
      ),
    );
    await waitFor(() => expect(within(card).queryByRole('textbox')).toBeNull());
  });

  it('keeps the text of a question that could not be sent', async () => {
    post.mockRejectedValue(new Error('no limit left'));
    show(<ReviewPage />);
    const card = await screen.findByTestId('key-change');
    fireEvent.click(within(card).getByRole('button', { name: 'Zapytaj o to' }));
    fireEvent.change(within(card).getByRole('textbox'), { target: { value: 'And tests?' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Zapytaj agenta' }));
    await waitFor(() => expect(post).toHaveBeenCalled());
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Zapytaj agenta' }).hasAttribute('disabled')).toBe(false));
    expect((within(card).getByRole('textbox') as HTMLTextAreaElement).value).toBe('And tests?');
  });

  it('offers other agents only, a reviewer first, and shows what the other agent added', async () => {
    state.talk.opinions = [opinion];
    state.brief = brief({ keyChanges: [key('a', { reasons: ['outside_requirements'], notes: [{ runId: 'run8', agentName: 'Ada', title: 'No limit', body: 'Not in the request.', line: 1 }] })] });
    show(<ReviewPage />);
    expect(await screen.findByText('One surprise.')).toBeTruthy();
    const card = screen.getByTestId('key-change');
    expect(within(card).getByText('Nikt o to nie prosił')).toBeTruthy();
    expect(within(card).getByText('Uwaga od Ada, linia 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zapytaj jeszcze jednego agenta' }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() =>
      expect(
        within(dialog)
          .getAllByRole('option')
          .map((o) => o.textContent),
      ).toEqual(['Ada', 'Code Reviewer']),
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Zapytaj' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rev1/opinions', { agentId: 'a3', version: 1, requestId: expect.any(String) }, expect.anything()));
  });

  it('shows all the code in the reading order, and a file outside the order is not lost', async () => {
    state.brief = brief({ readingOrder: [{ step: 'base', paths: ['src/a.ts', 'src/gone.ts'] }] });
    show(<ReviewPage />);
    const card = await screen.findByTestId('key-change');
    fireEvent.click(within(card).getByRole('button', { name: /plik/i }));
    const steps = await screen.findAllByTestId('reading-step');
    expect(steps.map((s) => within(s).getByRole('heading', { level: 2 }).textContent)).toEqual(['1. Na czym opiera się reszta', '2. Jak to działa']);
    expect(within(steps[0]!).getByText('Kluczowa zmiana')).toBeTruthy();
    expect(within(steps[1]!).getByText(/refund_b/)).toBeTruthy();
  });

  it('proposes a rule in my words and saves nothing until I say so', async () => {
    state.brief = brief({ ruleProposal: { reason: 'money', times: 2 } });
    show(<ReviewPage />);
    const box = await screen.findByTestId('rule-proposal');
    expect(within(box).getByText(/wróciła od Ciebie 2 razy .* Pieniądze/)).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValue({ saved: 'shared' });
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'Ask me first.' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Zapisz regułę' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rev1/rule', { decision: 'save', reason: 'money', text: 'Ask me first.' }, expect.anything()));
  });

  it('has no questions, second opinions or comments to start once the result cannot be decided', async () => {
    state.review = review({ canDecide: false, canAccept: false });
    state.talk.questions = [question];
    show(<ReviewPage />);
    expect(await screen.findByText('Nobody asked for one.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zapytaj o to' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Zapytaj innego agenta' })).toBeNull();
  });
});

describe('the Review queue (PLQ-977)', () => {
  const item = (id: string, over: Partial<ReviewQueueItem> = {}): ReviewQueueItem => ({
    id,
    title: `Result ${id}`,
    agentId: 'a1',
    agentName: 'Bee',
    projectId: 'p1',
    status: 'pending',
    version: 1,
    files: 2,
    additions: 1,
    deletions: 0,
    updatedAt: '2026-12-29T10:00:00Z',
    ...over,
  });

  it('groups results by what happens next, keeps workflow gates as links to their run and follows the project', async () => {
    state.queue = [item('r1'), item('r2', { status: 'revising' }), item('r3', { projectId: 'p2' })];
    waiting.mockReturnValue([
      { key: 'g', kind: 'workflow_gate', title: 'Approve the plan', link: '/workflows/runs/w1', createdAt: '2026-12-29T10:00:00Z' },
      { key: 't', kind: 'tool_approval', title: 'A tool', link: '/x', createdAt: '2026-12-29T10:00:00Z' },
    ]);
    project.mockReturnValue({ id: 'p1' });
    show(<ReviewQueuePage />);
    expect((await screen.findByRole('link', { name: 'Result r1' })).getAttribute('href')).toBe('/review/r1');
    expect(screen.getByText('Odesłane do poprawy')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Approve the plan' }).getAttribute('href')).toBe('/workflows/runs/w1');
    expect(screen.queryByText('A tool')).toBeNull();
    expect(screen.queryByText('Result r3')).toBeNull();
  });
});

describe('how the flow changes (PLQ-979, D230)', () => {
  const step = (title: string, over: Partial<ReviewFlowStep> = {}): ReviewFlowStep => ({ title, note: null, state: 'same', links: [], withoutChangedCode: false, ...over });
  const FLOW = {
    runId: 'run1',
    agentName: 'Bee',
    flows: [
      {
        title: 'Refund',
        stages: [
          [step('Order page')],
          [step('Refund button', { state: 'new', links: [{ path: 'src/a.ts', at: { side: 'new' as const, line: 1 } }] })],
          [step('Bank', { state: 'changed', withoutChangedCode: true })],
        ],
      },
    ],
  };

  it('marks what is new, says whose description it is, and a picked step leads to its code and a question', async () => {
    state.talk = { ...state.talk, flow: FLOW };
    show(<ReviewPage />);
    const section = within(await screen.findByRole('region', { name: 'Jak zmienia się działanie' }));
    expect(section.getByText(/To opis agenta Bee, żaden program go nie sprawdził/)).toBeTruthy();
    expect(section.getAllByTestId('flow-step').map((s) => s.textContent)).toEqual(['Order page', 'Refund buttonNowe', 'BankZmienioneBrak zmienionego kodu']);
    fireEvent.click(section.getByRole('button', { name: /Refund button/ }));
    fireEvent.click(section.getByRole('button', { name: 'Zapytaj o to' }));
    fireEvent.change(section.getByRole('textbox'), { target: { value: 'Who can press it?' } });
    fireEvent.click(section.getByRole('button', { name: 'Zapytaj agenta' }));
    await waitFor(() =>
      expect(post).toHaveBeenCalledWith(
        '/api/agents/reviews/rev1/questions',
        expect.objectContaining({ path: 'src/a.ts', side: 'new', start: 1, end: 1, body: 'Who can press it?' }),
        expect.anything(),
      ),
    );
    fireEvent.click(section.getByRole('button', { name: /Bank/ }));
    expect(section.getByText(/Do tego kroku nie prowadzi żaden zmieniony plik/)).toBeTruthy();
    expect(section.queryByRole('button', { name: 'Zapytaj o to' })).toBeNull();
  });

  it('offers to ask the agent only when nothing is drawn, and not to a person who only reads', async () => {
    show(<ReviewPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Poproś o rysunek' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rev1/flow', expect.objectContaining({ version: 1 }), expect.anything()));
    cleanup();
    state.talk = { ...state.talk, flowAsked: { runId: 'run9', status: 'running' } };
    show(<ReviewPage />);
    expect(await screen.findByText('Agent Bee opisuje działanie')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Poproś o rysunek' })).toBeNull();
    cleanup();
    state = { ...state, review: review({ canDecide: false }) };
    show(<ReviewPage />);
    await screen.findByTestId('review-verdict');
    expect(screen.queryByRole('region', { name: 'Jak zmienia się działanie' })).toBeNull();
  });
});
