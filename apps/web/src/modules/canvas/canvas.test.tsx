import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CanvasDocument } from '@hive/contracts';
import { collapseRows, diffCounts, hasConflictMarkers, lineDiff, threeWayMerge } from './merge';

// ---- pure helpers ----------------------------------------------------------------------------

describe('lineDiff / collapseRows', () => {
  it('lists removed before added lines', () => {
    expect(lineDiff('a\nb\nc\n', 'a\nB\nc\nd\n')).toEqual([
      { kind: 'same', text: 'a' },
      { kind: 'del', text: 'b' },
      { kind: 'add', text: 'B' },
      { kind: 'same', text: 'c' },
      { kind: 'add', text: 'd' },
    ]);
    expect(diffCounts(lineDiff('', 'x\ny'))).toEqual({ added: 2, removed: 0 });
  });

  it('collapses long unchanged stretches', () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join('\n');
    const rows = collapseRows(lineDiff(before, before.replace('l10', 'X')), 2);
    expect(rows[0]).toEqual({ kind: 'gap', count: 8 });
    expect(rows.filter((r) => r.kind !== 'gap').map((r) => ('text' in r ? r.text : ''))).toEqual(['l8', 'l9', 'l10', 'X', 'l11', 'l12']);
    expect(rows.at(-1)).toEqual({ kind: 'gap', count: 7 });
  });
});

const L = { mine: 'Moja wersja', theirs: 'Wersja zapisana' };

describe('threeWayMerge', () => {
  const base = '# Plan\n\n- a\n- b\n- c\n';

  it('takes non-overlapping changes from both sides', () => {
    const mine = '# Plan\n\n- a (moje)\n- b\n- c\n';
    const theirs = '# Plan\n\n- a\n- b\n- c\n- d\n';
    expect(threeWayMerge(base, mine, theirs, L)).toEqual({ text: '# Plan\n\n- a (moje)\n- b\n- c\n- d\n', conflicts: 0 });
  });

  it('takes an identical change once', () => {
    const both = '# Plan\n\n- a\n- B\n- c\n';
    expect(threeWayMerge(base, both, both, L)).toEqual({ text: both, conflicts: 0 });
  });

  it('marks overlapping different changes as a conflict with both versions', () => {
    const r = threeWayMerge(base, '# Plan\n\n- a\n- moje b\n- c\n', '# Plan\n\n- a\n- ich b\n- c\n', { mine: 'Twoja wersja', theirs: 'Wersja 3' });
    expect(r.conflicts).toBe(1);
    expect(r.text).toBe('# Plan\n\n- a\n<<<<<<< Twoja wersja\n- moje b\n=======\n- ich b\n>>>>>>> Wersja 3\n- c\n');
    expect(hasConflictMarkers(r.text)).toBe(true);
    expect(hasConflictMarkers('zwykły\n=======\ntekst')).toBe(false);
  });

  it('handles empty documents and one-sided edits', () => {
    expect(threeWayMerge('', 'moje\n', '', L)).toEqual({ text: 'moje\n', conflicts: 0 });
    expect(threeWayMerge('', '', 'ich\n', L)).toEqual({ text: 'ich\n', conflicts: 0 });
    expect(threeWayMerge('', 'moje\n', 'ich\n', L).conflicts).toBe(1);
    expect(threeWayMerge(base, base, '', L)).toEqual({ text: '', conflicts: 0 });
  });
});

// ---- ChannelCanvas ---------------------------------------------------------------------------

const doc = (over: Partial<CanvasDocument> = {}): CanvasDocument => ({
  id: 'c1',
  orgId: 'o1',
  channelId: 'ch1',
  title: 'Incydent',
  body: '# Incydent\n\n- a\n',
  revision: 2,
  updatedBy: { kind: 'user', id: 'u2' },
  updatedAt: new Date().toISOString(),
  createdAt: new Date().toISOString(),
  publishedDocId: null,
  publishedAt: null,
  ...over,
});

class FakeApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let server: CanvasDocument;
const put = vi.fn();
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ApiError: FakeApiError,
  useSession: () => ({ org: { id: 'o1' }, user: { id: 'u1' }, hasRole: () => true }),
  useWsTopic: () => {},
  useFeature: () => true,
  api: {
    get: vi.fn(async (url: string) => {
      if (url === '/api/chat/directory') return { users: [{ id: 'u2', name: 'Bob', avatarUrl: null }], agents: [] };
      if (url === '/api/canvas/channels/ch1') return { canvas: server, canWrite: true };
      throw new Error(`unexpected GET ${url}`);
    }),
    put: (...args: unknown[]) => put(...args),
    post: vi.fn(),
  },
}));

const { ChannelCanvas, mergeDraft, isDirty, draftFrom } = await import('./ChannelCanvas');

function renderCanvas() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <ChannelCanvas channelId="ch1" channelName="inc-1" layout="panel" />
    </QueryClientProvider>,
  );
}

describe('draft helpers', () => {
  it('detects edits and rebases on a newer revision', () => {
    const d = draftFrom(doc());
    expect(isDirty(d)).toBe(false);
    expect(isDirty({ ...d, body: `${d.body}\n\n` })).toBe(false);
    const mine = { ...d, body: '# Incydent\n\n- a\n- moje\n' };
    const { draft, conflicts } = mergeDraft(mine, doc({ revision: 3, body: '# Incydent (SEV-1)\n\n- a\n' }));
    expect(conflicts).toBe(0);
    expect(draft).toMatchObject({ body: '# Incydent (SEV-1)\n\n- a\n- moje\n', baseRevision: 3, title: 'Incydent' });
  });
});

describe('ChannelCanvas', () => {
  beforeEach(() => {
    server = doc();
    put.mockReset();
  });
  afterEach(cleanup);

  it('shows the document and who changed it last', async () => {
    renderCanvas();
    expect(await screen.findByRole('heading', { name: 'Incydent', level: 1 })).toBeTruthy();
    expect(screen.getByText(/Wersja 2 · Bob/)).toBeTruthy();
  });

  it('saves with expectedRevision', async () => {
    put.mockImplementation(async (_url: string, body: { body: string; expectedRevision: number }) => ({ canvas: doc({ body: body.body, revision: 3, updatedBy: { kind: 'user', id: 'u1' } }) }));
    renderCanvas();
    fireEvent.click(await screen.findByRole('button', { name: /Edytuj/ }));
    fireEvent.change(screen.getByLabelText('Treść dokumentu (markdown)'), { target: { value: '# Incydent\n\n- a\n- b\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Zapisz/ }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/canvas/channels/ch1', { body: '# Incydent\n\n- a\n- b\n', title: 'Incydent', expectedRevision: 2 }));
    expect(await screen.findByText(/Wersja 3 · Ty/)).toBeTruthy();
  });

  it('on a conflict merges both versions by hand', async () => {
    const theirs = doc({ revision: 3, body: '# Incydent\n\n- a\n- ich\n' });
    put.mockRejectedValueOnce(new FakeApiError(409, 'canvas_conflict', 'konflikt', { expectedRevision: 2, current: theirs }));
    renderCanvas();
    fireEvent.click(await screen.findByRole('button', { name: /Edytuj/ }));
    fireEvent.change(screen.getByLabelText('Treść dokumentu (markdown)'), { target: { value: '# Incydent\n\n- a\n- moje\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Zapisz/ }));
    expect(await screen.findByText('Dokument zmienił się w trakcie Twojej edycji')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Połącz ręcznie' }));
    const area = (await screen.findByLabelText('Treść dokumentu (markdown)')) as HTMLTextAreaElement;
    expect(area.value).toBe('# Incydent\n\n- a\n<<<<<<< Twoja wersja\n- moje\n=======\n- ich\n>>>>>>> Wersja 3\n');
    expect(screen.getByRole('alert').textContent).toContain('znaczniki konfliktu');
    expect((screen.getByRole('button', { name: /Zapisz/ }) as HTMLButtonElement).disabled).toBe(true);

    put.mockImplementation(async (_url: string, body: { body: string; expectedRevision: number }) => ({ canvas: doc({ body: body.body, revision: 4 }) }));
    fireEvent.change(area, { target: { value: '# Incydent\n\n- a\n- moje\n- ich\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Zapisz/ }));
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/canvas/channels/ch1', expect.objectContaining({ expectedRevision: 3 })));
  });

  it('on a conflict can keep mine (overwrite) or take theirs', async () => {
    const theirs = doc({ revision: 5, body: 'ich\n' });
    put.mockRejectedValueOnce(new FakeApiError(409, 'canvas_conflict', 'konflikt', { expectedRevision: 2, current: theirs }));
    put.mockImplementationOnce(async () => ({ canvas: doc({ body: 'moje\n', revision: 6 }) }));
    renderCanvas();
    fireEvent.click(await screen.findByRole('button', { name: /Edytuj/ }));
    fireEvent.change(screen.getByLabelText('Treść dokumentu (markdown)'), { target: { value: 'moje\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Zapisz/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Zachowaj moją' }));
    await waitFor(() => expect(put).toHaveBeenLastCalledWith('/api/canvas/channels/ch1', expect.objectContaining({ body: 'moje\n', expectedRevision: 5 })));

    put.mockRejectedValueOnce(new FakeApiError(409, 'canvas_conflict', 'konflikt', { expectedRevision: 6, current: doc({ revision: 7, body: 'nowe ich\n' }) }));
    fireEvent.click(await screen.findByRole('button', { name: /Edytuj/ }));
    fireEvent.change(screen.getByLabelText('Treść dokumentu (markdown)'), { target: { value: 'znowu moje\n' } });
    fireEvent.click(screen.getByRole('button', { name: /Zapisz/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Weź ich wersję' }));
    expect(await screen.findByText('nowe ich')).toBeTruthy();
    expect(screen.queryByLabelText('Treść dokumentu (markdown)')).toBeNull();
  });
});
