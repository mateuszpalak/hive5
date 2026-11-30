import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InboxItem, InboxResponse } from '@hive/contracts';

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
const push = vi.fn();
const PROJECT = { id: 'p1', name: 'Płatności' };
// the app's project context (top bar); null = all projects
let currentProject: typeof PROJECT | null = null;
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  isTypingEvent: (await vi.importActual<typeof import('@/lib/shortcuts')>('@/lib/shortcuts')).isTypingEvent,
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a) },
  useSession: () => ({ org: { id: 'org-1' }, projects: [PROJECT], project: currentProject }),
  useWsEvent: vi.fn(),
  ModuleSlot: () => null,
}));
vi.mock('@tanstack/react-router', () => ({ useRouter: () => ({ history: { push } }) }));

import { InboxView } from './InboxView';

const item = (id: string, extra: Partial<InboxItem> = {}): InboxItem => ({
  id,
  conversationId: id,
  kind: 'thread_reply',
  tags: ['threads'],
  title: `Pozycja ${id}`,
  preview: `podgląd ${id}`,
  link: `/chat/c1?message=${id}`,
  at: '2026-11-26T10:00:00.000Z',
  unread: true,
  needsAction: false,
  projectId: null,
  reply: { kind: 'none' },
  ...extra,
});

const row = async (text: string) => within(await screen.findByRole('listbox')).findByText(text);

const ITEMS = [
  item('thread:c1:m1', { reply: { kind: 'message', channelId: 'c1', threadId: 'm1' }, messageId: 'm2' }),
  item('workflow:r1:g', {
    kind: 'decision',
    title: 'Zatwierdź wdrożenie',
    needsAction: true,
    tags: ['needs_action'],
    reply: { kind: 'decision', ref: { runId: 'r1', nodeId: 'g', decisionKind: 'workflow_gate' } },
  }),
  item('reminder:rem1', { kind: 'reminder', title: 'Wyślij raport', tags: ['reminders'], ref: { reminderId: 'rem1' }, unread: false }),
];

function renderInbox() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <InboxView />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  get.mockImplementation(async (path: string, opts?: { query?: Record<string, unknown> }) => {
    if (path === '/api/dashboard/inbox') {
      const res: InboxResponse = { items: opts?.query?.['filter'] === 'reminders' ? [ITEMS[2]!] : ITEMS, counts: { all: 2, needs_action: 1 }, nextBefore: null, unavailable: [] };
      return res;
    }
    if (path === '/api/dashboard/inbox/conversation')
      return {
        channel: { id: 'c1', name: 'zespół', kind: 'public', projectId: null },
        threadId: 'm1',
        canWrite: true,
        draft: 'Szkic odpowiedzi',
        messages: [
          { id: 'm1', threadId: null, author: { kind: 'user', id: 'u1', name: 'Ala' }, body: 'Plan wdrożenia', createdAt: '2026-11-26T09:00:00.000Z', replyCount: 1 },
          { id: 'm2', threadId: 'm1', author: { kind: 'user', id: 'u2', name: 'Bob' }, body: 'Dzięki', createdAt: '2026-11-26T10:00:00.000Z', replyCount: 0 },
        ],
      };
    throw new Error(`unexpected GET ${path}`);
  });
  post.mockResolvedValue({ ok: true });
  put.mockResolvedValue({ draft: null });
});

afterEach(() => {
  cleanup();
  get.mockReset();
  post.mockReset();
  put.mockReset();
  push.mockReset();
  currentProject = null;
});

describe('InboxView', () => {
  it('lists items with filter counts and opens the thread with its draft', async () => {
    renderInbox();
    const first = await row('Pozycja thread:c1:m1');
    expect(screen.getByRole('tab', { name: /Wymaga decyzji/ }).textContent).toContain('1');
    fireEvent.click(first);
    // opening an unread item marks it read
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/dashboard/inbox/state', { items: [{ id: 'thread:c1:m1', conversationId: 'thread:c1:m1' }], read: true }));
    expect(await screen.findByText('Plan wdrożenia')).toBeTruthy();
    const box = (await screen.findByLabelText('Odpowiedz w wątku')) as HTMLTextAreaElement;
    expect(box.value).toBe('Szkic odpowiedzi');
  });

  it('sends a reply in place with Enter (Shift+Enter is a new line) and clears the draft', async () => {
    renderInbox();
    fireEvent.click(await row('Pozycja thread:c1:m1'));
    const box = (await screen.findByLabelText('Odpowiedz w wątku')) as HTMLTextAreaElement;
    expect(screen.getByText(/Enter wysyła/)).toBeTruthy();
    fireEvent.change(box, { target: { value: 'Zrobione' } });
    fireEvent.keyDown(box, { key: 'Enter', shiftKey: true });
    expect(post).not.toHaveBeenCalledWith('/api/chat/channels/c1/messages', expect.anything());
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/chat/channels/c1/messages', { body: 'Zrobione', threadId: 'm1' }));
    await waitFor(() => expect(put).toHaveBeenCalledWith('/api/dashboard/inbox/drafts', { channelId: 'c1', threadId: 'm1', body: '' }));
  });

  it('survives a scrollIntoView that returns a Promise (Chromium) when switching tabs', async () => {
    // Chromium returns a Promise from scrollIntoView; an effect with an expression body would hand it
    // to React as the cleanup and crash with "destroy is not a function" on unmount / re-run.
    const orig = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = (() => Promise.resolve()) as unknown as typeof orig;
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      renderInbox();
      fireEvent.click(await row('Pozycja thread:c1:m1'));
      expect(await screen.findByText('Plan wdrożenia')).toBeTruthy();
      for (const tab of [/Wzmianki/, /Wątki/, /Wymaga decyzji/, /Przypomnienia/, /Wszystko/]) {
        fireEvent.click(await screen.findByRole('tab', { name: tab }));
        expect(await screen.findByRole('tablist')).toBeTruthy();
      }
      expect(errors.mock.calls.some((c) => String(c[0]).includes('destroy is not a function'))).toBe(false);
    } finally {
      Element.prototype.scrollIntoView = orig;
      errors.mockRestore();
    }
  });

  it('moves with j/k and sends a gate to its run page instead of deciding it in place', async () => {
    renderInbox();
    fireEvent.click(await row('Pozycja thread:c1:m1'));
    act(() => {
      fireEvent.keyDown(window, { key: 'j' });
    });
    expect(await screen.findByRole('button', { name: 'Otwórz i zdecyduj' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Zatwierdź wdrożenie' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Zatwierdź' })).toBeNull();
    expect(post).not.toHaveBeenCalledWith('/api/workflows/runs/r1/approvals/g', expect.anything());
    // k goes back, j forward again; e marks the selected item as done
    act(() => {
      fireEvent.keyDown(window, { key: 'k' });
    });
    expect(screen.getByRole('heading', { name: 'Pozycja thread:c1:m1' })).toBeTruthy();
    act(() => {
      fireEvent.keyDown(window, { key: 'j' });
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'e' });
    });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/dashboard/inbox/state', { items: [{ id: 'workflow:r1:g', conversationId: 'workflow:r1:g' }], done: true }));
  });

  it('reminders get „Gotowe” and „Przypomnij później”', async () => {
    renderInbox();
    fireEvent.click(await screen.findByRole('tab', { name: /Przypomnienia/ }));
    fireEvent.click(await row('Wyślij raport'));
    fireEvent.click(await screen.findByRole('button', { name: 'Gotowe' }));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/dashboard/inbox/reminders/rem1/done'));
    expect(screen.getByRole('button', { name: 'Przypomnij później' })).toBeTruthy();
  });
  it('with all projects in the top bar: no „Projekt” tab and no project in the query', async () => {
    renderInbox();
    await row('Pozycja thread:c1:m1');
    expect(screen.queryByRole('tab', { name: /^Projekt/ })).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(get).toHaveBeenCalledWith('/api/dashboard/inbox', { query: { filter: 'all', projectId: null, before: null, limit: 50 } });
  });

  it('follows the project chosen in the top bar; „Projekt” uses it without a select of its own', async () => {
    currentProject = PROJECT;
    renderInbox();
    await row('Pozycja thread:c1:m1');
    expect(get).toHaveBeenCalledWith('/api/dashboard/inbox', { query: { filter: 'all', projectId: 'p1', before: null, limit: 50 } });
    fireEvent.click(screen.getByRole('tab', { name: /^Projekt/ }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard/inbox', { query: { filter: 'project', projectId: 'p1', before: null, limit: 50 } }));
    expect(screen.queryByRole('combobox')).toBeNull();
  });
  it('falls back to „All” when the top bar switches to all projects while „Projekt” is open', async () => {
    currentProject = PROJECT;
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={qc}>
        <InboxView />
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('tab', { name: /^Projekt/ }));
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard/inbox', expect.objectContaining({ query: expect.objectContaining({ filter: 'project' }) })));
    get.mockClear();
    currentProject = null;
    rerender(
      <QueryClientProvider client={qc}>
        <InboxView />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(get).toHaveBeenCalledWith('/api/dashboard/inbox', { query: { filter: 'all', projectId: null, before: null, limit: 50 } }));
    expect(screen.queryByRole('tab', { name: /^Projekt/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /Wszystko/, selected: true })).toBeTruthy();
  });
});
