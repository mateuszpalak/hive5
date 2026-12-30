import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import type { AgentRunDetails, DiffComment, DiffLineRange, ResultDiff, ResultFileDiff, ResultReview, ResultVersion, RunStatus, RunWorktree } from '@hive/contracts';

const get = vi.fn();
const post = vi.fn();
const del = vi.fn();
const navigate = vi.fn();
const onRevise = vi.fn();
const onShowComment = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/use-media-query')),
  ...(await vi.importActual<object>('@/lib/composer-tokens')),
  ...(await vi.importActual<object>('@/app/review-findings/ReviewFindingsPanel')),
  ...(await vi.importActual<object>('@/app/review-findings/messages')),
  useProviderNames: () => ({ claude: 'Claude', codex: 'Codex' }),
  api: { get: (...args: unknown[]) => get(...args), post: (...args: unknown[]) => post(...args), delete: (...args: unknown[]) => del(...args) },
  useSession: () => ({ user: { id: 'u1', name: 'Ala' }, org: { id: 'o1' }, hasRole: () => false }),
  useWsEvent: () => undefined,
  useWsTopic: () => undefined,
}));
vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => navigate,
  useLocation: ({ select }: { select: (l: { hash: string }) => string }) => select({ hash: '' }),
  Link: ({ children, to, params, hash, ...rest }: { children: ReactNode; to: string; params: Record<string, string>; hash?: string }) => (
    <a href={`${to.replace(/\$(\w+)/, (_, name: string) => params[name] ?? '')}${hash ? `#${hash}` : ''}`} {...rest}>
      {children}
    </a>
  ),
}));

const { ResultReviewPanel } = await import('./ResultReviewPanel');
const { ResultDiffView } = await import('./ResultDiffView');
const { ChatReviewCard } = await import('./ReviewCards');
const { nextSelection, splitRows, filesLabel } = await import('./diff-rows');
const { WorktreePanel } = await import('./WorktreePanel');
const { RunMessage } = await import('../run/RunMessage');
const { composerTokens } = await import('@/lib/composer-tokens');
const { waitingLabel } = await import('./DiffComments');

const file = (path: string, lines: ResultFileDiff['hunks'][number]['lines'], extra: Partial<ResultFileDiff> = {}): ResultFileDiff => ({
  path,
  oldPath: null,
  change: 'modified',
  additions: lines.filter((l) => l.kind === 'add').length,
  deletions: lines.filter((l) => l.kind === 'del').length,
  binary: false,
  tooLarge: false,
  hunks: [{ header: '@@ -1,2 +1,2 @@', oldStart: 1, newStart: 1, lines }],
  ...extra,
});

const payV1 = file('src/pay.ts', [
  { kind: 'context', oldNo: 1, newNo: 1, text: 'export const a = 1;' },
  { kind: 'del', oldNo: 2, newNo: null, text: 'export const b = 2;' },
  { kind: 'add', oldNo: null, newNo: 2, text: 'export const b = 3;' },
]);
const payV2 = file('src/pay.ts', [
  { kind: 'context', oldNo: 1, newNo: 1, text: 'export const a = 1;' },
  { kind: 'add', oldNo: null, newNo: 2, text: 'export const c = 4;' },
]);

const version = (n: number, extra: Partial<ResultVersion> = {}): ResultVersion => ({
  id: `v${n}`,
  version: n,
  runId: `run${n}`,
  commitSha: `${n}`.repeat(40),
  feedback: null,
  feedbackBy: null,
  files: [{ path: 'src/pay.ts', oldPath: null, change: 'modified', additions: 1, deletions: n === 1 ? 1 : 0, binary: false }],
  additions: 1,
  deletions: n === 1 ? 1 : 0,
  status: 'pending',
  decidedBy: null,
  decidedAt: null,
  createdAt: '2026-11-29T10:00:00Z',
  ...extra,
});

const reviewOf = (extra: Partial<ResultReview> = {}): ResultReview => ({
  id: 'rv1',
  orgId: 'o1',
  agentId: 'a1',
  agentName: 'Implementer',
  taskId: 't1',
  projectId: 'p1',
  branch: 'hive/task-7',
  baseSha: '0'.repeat(40),
  status: 'pending',
  latestVersion: 2,
  acceptedVersion: null,
  acceptedBy: null,
  acceptedAt: null,
  revisionRunId: null,
  merge: null,
  versions: [version(1, { status: 'superseded' }), version(2, { feedback: 'Dodaj c', feedbackBy: { id: 'u2', name: 'Jan' } })],
  canDecide: true,
  canAccept: true,
  createdAt: '2026-11-29T10:00:00Z',
  updatedAt: '2026-11-29T10:00:00Z',
  ...extra,
});

const diffs: Record<string, ResultDiff> = {
  '1:': { reviewId: 'rv1', from: null, to: 1, files: [payV1], truncated: false },
  '2:': { reviewId: 'rv1', from: null, to: 2, files: [payV2, file('src/new.ts', [{ kind: 'add', oldNo: null, newNo: 1, text: 'export {};' }], { change: 'added' })], truncated: false },
  '2:1': { reviewId: 'rv1', from: 1, to: 2, files: [payV2], truncated: false },
};

function wrap(children: ReactNode) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

const comment = (id: string, extra: Partial<DiffComment> = {}): DiffComment => ({
  id,
  runId: 'run2',
  reviewId: 'rv1',
  version: 2,
  path: 'src/pay.ts',
  side: 'new',
  start: 2,
  end: 2,
  quote: 'export const c = 4;',
  body: 'Usuń c',
  author: { id: 'u1', name: 'Ala' },
  state: 'draft',
  sentAt: null,
  sentVia: null,
  sentRunId: null,
  outdated: false,
  createdAt: '2026-11-29T10:00:00Z',
  updatedAt: '2026-11-29T10:00:00Z',
  ...extra,
});
const runOf = (over: Partial<AgentRunDetails> = {}) =>
  ({ id: 'run1', actingUserId: 'u1', runner: 'server', runtime: 'sdk', error: null, prompt: 'Popraw płatności', context: { taskId: 't1' }, ...over }) as AgentRunDetails;
let reviewComments: DiffComment[] = [];
let runComments: DiffComment[] = [];
let worktree: RunWorktree;

beforeEach(() => {
  reviewComments = [];
  runComments = [];
  worktree = { runId: 'run1', available: true, reason: null, base: 'turn', reviewId: null, latestVersion: null, files: [payV2], truncated: false, checkedAt: '2026-11-29T10:00:00Z' };
  get.mockImplementation(async (url: string, schema: { parse: (v: unknown) => unknown }, opts?: { query?: { version?: number; against?: number; ids?: string } }) => {
    const answer = (body: unknown) => schema.parse(body);
    if (url === '/api/agents/reviews/rv1/comments') return answer({ comments: reviewComments });
    if (url === '/api/agents/runs/run1/comments') return answer({ comments: runComments });
    if (url === '/api/agents/runs/run1/continue')
      return answer({ runId: 'run1', mode: 'new_session', payer: true, outsideWorkflow: false, direct: false, windowEndsAt: null, waiting: false, canEnd: false });
    if (url === '/api/agents/runs/run1/worktree') return answer({ worktree });
    if (url === '/api/agents/reviews/rv1/diff') return answer({ diff: diffs[`${opts!.query!.version}:${opts!.query!.against ?? ''}`] });
    if (url === '/api/agents/reviews/by-runs') return answer({ runs: [{ runId: 'run2', reviewId: 'rv1' }], reviews: [reviewOf()] });
    throw new Error(`unexpected ${url}`);
  });
});

afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
  del.mockReset();
  navigate.mockReset();
  onRevise.mockReset();
  localStorage.clear();
});

describe('diff helpers', () => {
  it('pairs deletions with additions for the side-by-side view and extends selections', () => {
    expect(splitRows(payV1.hunks[0]!.lines).map((r) => [r.left?.text ?? null, r.right?.text ?? null])).toEqual([
      ['export const a = 1;', 'export const a = 1;'],
      ['export const b = 2;', 'export const b = 3;'],
    ]);
    const one = nextSelection(null, { path: 'a', side: 'new', no: 4 }, false);
    expect(one).toEqual({ path: 'a', side: 'new', start: 4, end: 4 });
    expect(nextSelection(one, { path: 'a', side: 'new', no: 2 }, true)).toEqual({ path: 'a', side: 'new', start: 2, end: 4 });
    expect(nextSelection(one, { path: 'a', side: 'new', no: 4 }, false)).toBeNull();
    expect([filesLabel(1), filesLabel(3), filesLabel(5), filesLabel(12), filesLabel(22)]).toEqual(['1 plik', '3 pliki', '5 plików', '12 plików', '22 pliki']);
  });
});

describe('ResultDiffView', () => {
  it('renders unified and split rows, and reports line selections for later line comments', () => {
    const onSelect = vi.fn<(r: DiffLineRange | null, via: string) => void>();
    const { rerender } = render(<ResultDiffView files={[payV1]} mode="unified" onSelectLines={onSelect} />);
    const section = screen.getByRole('region', { name: 'src/pay.ts' });
    expect(within(section).getAllByRole('row')).toHaveLength(4);
    expect(section.textContent).toContain('usunięto: export const b = 2;');
    fireEvent.click(screen.getByRole('button', { name: 'Zaznacz linię 2' }));
    expect(onSelect).toHaveBeenLastCalledWith({ path: 'src/pay.ts', side: 'new', start: 2, end: 2 }, 'keyboard');

    rerender(<ResultDiffView files={[payV1]} mode="split" selection={{ path: 'src/pay.ts', side: 'new', start: 2, end: 2 }} onSelectLines={onSelect} />);
    expect(within(screen.getByRole('region', { name: 'src/pay.ts' })).getAllByRole('row')).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: /^src\/pay\.ts/ }));
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('selects a range by dragging over line numbers and extends it with Shift+↓ from the keyboard', () => {
    const onSelect = vi.fn<(r: DiffLineRange | null, via: string) => void>();
    const twoAdds = file('src/b.ts', [
      { kind: 'add', oldNo: null, newNo: 1, text: 'a' },
      { kind: 'add', oldNo: null, newNo: 2, text: 'b' },
      { kind: 'add', oldNo: null, newNo: 3, text: 'c' },
    ]);
    const { rerender } = render(<ResultDiffView files={[twoAdds]} mode="unified" onSelectLines={onSelect} />);
    const line = (n: number) => screen.getByRole('button', { name: `Zaznacz linię ${n}` });
    fireEvent.pointerDown(line(1), { button: 0 });
    expect(onSelect).toHaveBeenLastCalledWith({ path: 'src/b.ts', side: 'new', start: 1, end: 1 }, 'pointer');
    fireEvent.pointerEnter(line(3));
    expect(onSelect).toHaveBeenLastCalledWith({ path: 'src/b.ts', side: 'new', start: 1, end: 3 }, 'pointer');
    fireEvent.pointerUp(window);
    onSelect.mockClear();
    fireEvent.pointerEnter(line(2));
    expect(onSelect).not.toHaveBeenCalled();

    rerender(<ResultDiffView files={[twoAdds]} mode="unified" selection={{ path: 'src/b.ts', side: 'new', start: 1, end: 1 }} onSelectLines={onSelect} />);
    line(1).focus();
    fireEvent.keyDown(line(1), { key: 'ArrowDown', shiftKey: true });
    expect(document.activeElement).toBe(line(2));
    expect(onSelect).toHaveBeenLastCalledWith({ path: 'src/b.ts', side: 'new', start: 1, end: 2 }, 'keyboard');
  });

  it('has no line buttons without a selection handler', () => {
    render(<ResultDiffView files={[payV1]} mode="unified" />);
    expect(screen.queryByRole('button', { name: /Zaznacz/ })).toBeNull();
  });
});

describe('ResultReviewPanel', () => {
  it('shows the latest version, switches versions and compares vN with vN-1', async () => {
    render(wrap(<ResultReviewPanel review={reviewOf()} onRevise={onRevise} />));
    expect(await screen.findByRole('region', { name: 'src/new.ts' })).toBeTruthy();
    expect(screen.getByText(/odpowiada na poprawkę od Jan/)).toBeTruthy();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Porównaj z v1' }));
    await waitFor(() => expect(screen.getByRole('navigation', { name: 'Zmienione pliki' }).textContent).toContain('względem v1'));
    expect(screen.queryByRole('region', { name: 'src/new.ts' })).toBeNull();

    fireEvent.click(screen.getByRole('tab', { name: 'v1' }));
    expect(await screen.findByText('export const b = 3;')).toBeTruthy();
    expect(screen.getByText(/Decyzja dotyczy najnowszej wersji v2/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Przyjmij tę wersję' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż v2' }));
    expect(screen.getByRole('button', { name: 'Przyjmij tę wersję' })).toBeTruthy();
  });

  it('keeps the commit action disabled until the latest version is accepted, then accepts it', async () => {
    post.mockResolvedValue({ review: reviewOf({ status: 'accepted', acceptedVersion: 2, acceptedBy: { id: 'u1', name: 'Ala' }, acceptedAt: new Date().toISOString() }) });
    render(wrap(<ResultReviewPanel review={reviewOf()} onRevise={onRevise} />));
    const merge = screen.getByRole('button', { name: 'Utwórz commit i PR' }) as HTMLButtonElement;
    expect(merge.disabled).toBe(true);
    expect(screen.getByText('Dostępne po przyjęciu najnowszej wersji.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Przyjmij tę wersję' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rv1/accept', { version: 2 }, expect.anything()));

    cleanup();
    render(wrap(<ResultReviewPanel review={reviewOf({ status: 'accepted', acceptedVersion: 2, acceptedBy: { id: 'u1', name: 'Ala' }, acceptedAt: new Date().toISOString() })} onRevise={onRevise} />));
    expect(screen.getByText('Przyjęta przez')).toBeTruthy();
    expect(screen.getByText('Ala')).toBeTruthy();
    const enabled = screen.getByRole('button', { name: 'Utwórz commit i PR' }) as HTMLButtonElement;
    expect(enabled.disabled).toBe(false);
    post.mockResolvedValue({ review: reviewOf({ status: 'merged' }) });
    fireEvent.click(enabled);
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rv1/merge', { version: 2 }, expect.anything()));
  });

  it('„Popraw” leads to the one message field, which revises the latest version with a stable request id', async () => {
    render(wrap(<ResultReviewPanel review={reviewOf()} onRevise={onRevise} />));
    fireEvent.click(screen.getByRole('button', { name: 'Popraw' }));
    expect(onRevise).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('textbox')).toBeNull();
    cleanup();

    post.mockResolvedValue({ review: reviewOf({ status: 'revising', revisionRunId: 'run3' }), runId: 'run3' });
    render(wrap(<RunMessage run={runOf()} status="succeeded" review={reviewOf()} onShowComment={onShowComment} />));
    const field = screen.getByRole('textbox', { name: 'Wiadomość do agenta' });
    expect(field.getAttribute('placeholder')).toBe('Co agent ma poprawić w v2?');
    expect(screen.getByText(/znów wymaga przyjęcia/)).toBeTruthy();
    expect((screen.getByTestId('run-message-send') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(field, { target: { value: 'Dopisz test' } });
    fireEvent.click(screen.getByTestId('run-message-send'));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const [url, body] = post.mock.calls[0] as [string, { requestId: string }];
    expect(url).toBe('/api/agents/reviews/rv1/revise');
    expect(body).toMatchObject({ version: 2, feedback: 'Dopisz test', commentIds: [] });
    expect(body.requestId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/agents/runs/$runId', params: { runId: 'run3' } }));
  });

  it('turns selected lines into a token of the message field and sends it with the text', async () => {
    render(
      wrap(
        <>
          <ResultReviewPanel review={reviewOf()} onRevise={onRevise} />
          <RunMessage run={runOf()} status="succeeded" review={reviewOf()} onShowComment={onShowComment} />
        </>,
      ),
    );
    const section = await screen.findByRole('region', { name: 'src/pay.ts' });
    fireEvent.click(within(section).getByRole('button', { name: 'Zaznacz linię 2' }));
    const box = await screen.findByTestId('line-comment-box');
    expect(box.textContent).toContain('src/pay.ts, linia 2');
    post.mockResolvedValueOnce({ comment: comment('c1') });
    fireEvent.change(within(box).getByRole('textbox'), { target: { value: 'Usuń c' } });
    fireEvent.click(within(box).getByRole('button', { name: 'Wyślij agentowi' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rv1/comments', { path: 'src/pay.ts', side: 'new', start: 2, end: 2, body: 'Usuń c', version: 2 }, expect.anything()));
    expect((await screen.findByTestId('line-comment')).textContent).toContain('w wiadomości');
    const message = screen.getByTestId('run-message');
    fireEvent.click(within(within(message).getByRole('list', { name: 'Komentarze w wiadomości' })).getByText('pay.ts:2'));
    expect(onShowComment).toHaveBeenCalledWith('c1');
    expect(screen.queryByTestId('line-comment-box')).toBeNull();

    post.mockResolvedValueOnce({ review: reviewOf({ status: 'revising', revisionRunId: 'run3' }), runId: 'run3' });
    fireEvent.change(within(message).getByRole('textbox'), { target: { value: 'I dopisz test' } });
    fireEvent.click(within(message).getByTestId('run-message-send'));
    await waitFor(() =>
      expect(post).toHaveBeenLastCalledWith('/api/agents/reviews/rv1/revise', expect.objectContaining({ version: 2, feedback: 'I dopisz test', commentIds: ['c1'] }), expect.anything()),
    );
  });

  it('removes a token from the message and carries earlier comments as outdated', async () => {
    reviewComments = [comment('c1'), comment('old', { version: 1, state: 'sent', sentVia: 'turn', sentRunId: 'run2', outdated: true, body: 'Zmień b' })];
    del.mockResolvedValue(undefined);
    render(
      wrap(
        <>
          <ResultReviewPanel review={reviewOf()} onRevise={onRevise} />
          <RunMessage run={runOf()} status="succeeded" review={reviewOf()} onShowComment={onShowComment} />
        </>,
      ),
    );
    const earlier = (await screen.findByText(/Komentarze z wcześniejszych wersji \(1\)/)).closest('details')!;
    expect(earlier.textContent).toContain('nieaktualny');
    expect(earlier.textContent).toContain('wysłany jako kolejna tura');
    fireEvent.click(await within(screen.getByTestId('run-message')).findByRole('button', { name: 'Usuń z wiadomości: src/pay.ts:2' }));
    await waitFor(() => expect(del).toHaveBeenCalledWith('/api/agents/diff-comments/c1'));
  });

  it('while the agent revises the result, the field says where to write', () => {
    render(wrap(<RunMessage run={runOf()} status="succeeded" review={reviewOf({ status: 'revising', revisionRunId: 'run3' })} onShowComment={onShowComment} />));
    const field = screen.getByRole('textbox') as HTMLTextAreaElement;
    expect(field.disabled).toBe(true);
    expect(field.placeholder).toContain('Napisz w przebiegu poprawki');
  });

  it('PLQ-618: a reader who did not start the run comments and revises, but sees no accept or commit', async () => {
    render(wrap(<ResultReviewPanel review={reviewOf({ canAccept: false })} onRevise={onRevise} />));
    expect(screen.queryByRole('button', { name: 'Przyjmij tę wersję' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Utwórz commit i PR' })).toBeNull();
    expect(screen.queryByText('Dostępne po przyjęciu najnowszej wersji.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Popraw' })).toBeTruthy();
    expect(screen.getByText(/Wynik przyjmuje i commit tworzy osoba, która uruchomiła ten przebieg/)).toBeTruthy();
    expect(await screen.findAllByRole('button', { name: /Zaznacz linię/ })).not.toHaveLength(0);
  });

  it('offers no line comments while comparing versions', async () => {
    render(wrap(<ResultReviewPanel review={reviewOf()} onRevise={onRevise} />));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Porównaj z v1' }));
    expect(await screen.findByText(/Komentarze do linii dodasz w widoku względem stanu przed pracą agenta/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Zaznacz linię/ })).toBeNull();
  });

  it('shows who committed the result and hides decisions for API tokens', () => {
    render(
      wrap(
        <ResultReviewPanel
          onRevise={onRevise}
          review={reviewOf({
            status: 'merged',
            canDecide: false,
            canAccept: false,
            merge: {
              at: new Date().toISOString(),
              by: { id: 'u1', name: 'Ala' },
              commitSha: 'abcdef1234567890',
              branch: 'hive/task-7',
              pushed: true,
              pullRequestUrl: 'https://github.com/acme/shop/pull/new/hive/task-7',
              pushError: null,
            },
          })}
        />,
      ),
    );
    expect(screen.getByText('abcdef1')).toBeTruthy();
    expect((screen.getByRole('link', { name: /Otwórz PR na GitHubie/ }) as HTMLAnchorElement).href).toContain('/pull/new/hive/task-7');
    expect(screen.queryByRole('button', { name: 'Przyjmij tę wersję' })).toBeNull();
  });
});

describe('ResultReviewPanel on a phone (PLQ-941)', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 639px)', addEventListener: () => undefined, removeEventListener: () => undefined }));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'Więcej działań dla tej wersji' }));

  it('shows the acceptance as the one button and keeps the rest in the menu', async () => {
    post.mockResolvedValue({ review: reviewOf({ status: 'accepted', acceptedVersion: 2 }) });
    render(wrap(<ResultReviewPanel review={reviewOf()} onRevise={onRevise} />));
    expect(screen.queryByRole('button', { name: 'Popraw' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Utwórz commit i PR' })).toBeNull();
    openMenu();
    const commit = screen.getByRole('menuitem', { name: /Utwórz commit i PR/ }) as HTMLButtonElement;
    expect(commit.disabled).toBe(true);
    expect(commit.textContent).toContain('Dostępne po przyjęciu najnowszej wersji.');
    fireEvent.click(screen.getByRole('menuitem', { name: 'Popraw' }));
    expect(onRevise).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Przyjmij tę wersję' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rv1/accept', { version: 2 }, expect.anything()));
  });

  it('makes the commit the one button after acceptance', async () => {
    post.mockResolvedValue({ review: reviewOf({ status: 'merged' }) });
    render(wrap(<ResultReviewPanel review={reviewOf({ status: 'accepted', acceptedVersion: 2 })} onRevise={onRevise} />));
    openMenu();
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Popraw']);
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz commit i PR' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/reviews/rv1/merge', { version: 2 }, expect.anything()));
  });

  it('needs no menu when the reader can only revise', () => {
    render(wrap(<ResultReviewPanel review={reviewOf({ canAccept: false })} onRevise={onRevise} />));
    expect(screen.getByRole('button', { name: 'Popraw' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Więcej działań dla tej wersji' })).toBeNull();
  });

  it('folds the file list above the diff', async () => {
    render(wrap(<ResultReviewPanel review={reviewOf()} onRevise={onRevise} />));
    expect(await screen.findByRole('region', { name: 'src/new.ts' })).toBeTruthy();
    const list = screen.getByRole('navigation', { name: 'Zmienione pliki' });
    const fold = within(list).getByRole('button', { expanded: false });
    expect(fold.textContent).toContain('2 pliki');
    expect(within(list).queryByRole('link')).toBeNull();
    fireEvent.click(fold);
    expect(
      within(list)
        .getAllByRole('link')
        .map((l) => l.textContent),
    ).toEqual(['src/pay.ts+1 −0', 'src/new.ts+1 −0']);
  });
});

describe('ChatReviewCard', () => {
  it('summarises the turn’s result under the reply and links to the review', async () => {
    render(wrap(<ChatReviewCard runId="run2" streaming={false} messageId="m1" channelId="c1" agentId="a1" />));
    const card = await screen.findByTestId('chat-review-card');
    expect(card.textContent).toContain('Wynik v2');
    expect(card.textContent).toContain('Czeka na przegląd');
    expect((within(card).getByRole('link', { name: /Otwórz przegląd/ }) as HTMLAnchorElement).getAttribute('href')).toBe('/review/rv1');
  });

  it('renders nothing for a reply without a result', async () => {
    get.mockImplementation(async () => ({ runs: [], reviews: [] }));
    const { container } = render(wrap(<ChatReviewCard runId="run9" streaming={false} messageId="m2" channelId="c1" agentId="a1" />));
    await waitFor(() => expect(get).toHaveBeenCalled());
    expect(container.textContent).toBe('');
  });
});

describe('live changes and their comments (PLQ-431)', () => {
  const page = (run: AgentRunDetails, status: RunStatus) => (
    <>
      <WorktreePanel run={{ id: run.id, status }} />
      <RunMessage run={run} status={status} review={null} onShowComment={onShowComment} />
    </>
  );
  const run = runOf();

  it('shows the changes and sends comments on them as the next turn, also without a text', async () => {
    runComments = [comment('w1', { version: null, reviewId: null, runId: 'run1' })];
    post.mockResolvedValue({ mode: 'turn', runId: 'run9', comments: [] });
    render(wrap(page(run, 'succeeded')));
    expect(await screen.findByRole('region', { name: 'src/pay.ts' })).toBeTruthy();
    expect(screen.getByRole('navigation', { name: 'Zmienione pliki' }).textContent).toContain('względem stanu przed tą turą');
    const message = screen.getByTestId('run-message');
    await within(message).findByText('pay.ts:2');
    fireEvent.click(within(message).getByTestId('run-message-send'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/agents/runs/run1/comments/send', expect.objectContaining({ commentIds: ['w1'], text: '' }), expect.anything()));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith({ to: '/agents/runs/$runId', params: { runId: 'run9' } }));
  });

  it('keeps the tokens while a turn-based run works and says why', async () => {
    runComments = [comment('w1', { version: null, reviewId: null, runId: 'run1' })];
    render(wrap(page(run, 'running')));
    const message = screen.getByTestId('run-message');
    expect(await within(message).findByText('pay.ts:2')).toBeTruthy();
    expect(within(message).getByRole('textbox').getAttribute('placeholder')).toContain('nie przyjmuje korekt w trakcie');
    expect((within(message).getByTestId('run-message-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('moves a chat turn’s comments into the chat composer of its conversation', async () => {
    runComments = [comment('w1', { version: null, reviewId: null, runId: 'run1' })];
    render(wrap(page(runOf({ context: { chatMessageId: 'm1', channelId: 'ch1', conversationId: 'tab2' } }), 'succeeded')));
    const bridge = await screen.findByTestId('chat-composer-bridge');
    expect(bridge.textContent).toContain('1 komentarz czeka');
    fireEvent.click(within(bridge).getByRole('button', { name: 'Otwórz w rozmowie' }));
    const tokens = composerTokens.get({ channelId: 'ch1', conversationId: 'tab2' });
    expect(tokens.map((t) => t.label)).toEqual(['pay.ts:2']);
    expect(tokens[0]!.text).toContain('`src/pay.ts:2`');
    expect(tokens[0]!.text).toContain('Usuń c');
    expect(navigate).toHaveBeenCalledWith({ to: '/chat/ch1?c=tab2' });
    composerTokens.clear({ channelId: 'ch1', conversationId: 'tab2' });
    expect([waitingLabel(3), waitingLabel(5), waitingLabel(22)]).toEqual(['3 komentarze czekają', '5 komentarzy czeka', '22 komentarze czekają']);
  });

  it('says why there is nothing to show', async () => {
    worktree = { ...worktree, available: false, reason: 'Ten przebieg nie pracuje w repozytorium git na serwerze, więc nie ma zmian w plikach do pokazania.', files: [] };
    render(wrap(<WorktreePanel run={{ id: 'run1', status: 'succeeded' }} />));
    expect(await screen.findByText(/nie pracuje w repozytorium git/)).toBeTruthy();
  });
});
