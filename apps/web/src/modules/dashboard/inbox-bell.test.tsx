import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { InboxItem } from '@hive/contracts';

const navigate = vi.fn();
const get = vi.fn();
const post = vi.fn(async (url: string) => (url.endsWith('read-all') ? { marked: 2 } : {}));
let featureOn = true;

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => navigate }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({ org: { id: 'o1' }, project: null }),
  useFeature: () => featureOn,
  useWsEvent: vi.fn(),
  TopBarButton: (p: Record<string, unknown>) => <button type="button" {...p} />,
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...(a as [string])) },
}));

const { InboxBell, BELL_PAGE_SIZE } = await import('./InboxBell');

const item = (i: number, extra: Partial<InboxItem> = {}): InboxItem => ({
  id: `i${i}`,
  conversationId: `c${i}`,
  kind: 'reminder',
  tags: ['all'],
  title: `Item ${i}`,
  preview: `Preview ${i}`,
  link: `/chat/ch${i}`,
  at: new Date(Date.UTC(2026, 11, 12, 12, 0, 0) - i * 60_000).toISOString(),
  unread: i < 2,
  needsAction: false,
  projectId: null,
  reply: { kind: 'none' },
  ...extra,
});

function setup(pages: Record<string, { items: InboxItem[]; nextBefore: string | null }>, count = 2) {
  get.mockImplementation(async (url: string, _schema: unknown, opts?: { query?: Record<string, unknown> }) => {
    if (url === '/api/dashboard/inbox/count') return { count, unread: count, needsAction: 0 };
    if (url === '/api/dashboard/inbox') {
      const page = pages[String(opts?.query?.['before'] ?? 'first')]!;
      return { ...page, counts: {}, unavailable: [] };
    }
    throw new Error(`unexpected GET ${url}`);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <InboxBell variant="bar" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  featureOn = true;
  get.mockReset();
  post.mockClear();
  navigate.mockClear();
});
afterEach(cleanup);

describe('InboxBell', () => {
  it('is hidden when the person turned the Inbox off', () => {
    featureOn = false;
    setup({ first: { items: [], nextBefore: null } });
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows the count and asks for one page of 20, with "Load more" for the next', async () => {
    const first = Array.from({ length: BELL_PAGE_SIZE }, (_, i) => item(i));
    setup({ first: { items: first, nextBefore: first.at(-1)!.at }, [first.at(-1)!.at]: { items: [item(30)], nextBefore: null } });
    const bell = await screen.findByRole('button', { name: 'Powiadomienia: 2 nieprzeczytane lub czekające na decyzję' });
    fireEvent.click(bell);
    const panel = await screen.findByRole('dialog', { name: 'Powiadomienia' });
    await within(panel).findByText('Item 0');
    expect(within(panel).getAllByRole('listitem')).toHaveLength(BELL_PAGE_SIZE);
    expect(get).toHaveBeenCalledWith('/api/dashboard/inbox', expect.anything(), { query: { filter: 'all', limit: BELL_PAGE_SIZE } });

    fireEvent.click(within(panel).getByRole('button', { name: 'Załaduj więcej' }));
    await within(panel).findByText('Item 30');
    expect(within(panel).getAllByRole('listitem')).toHaveLength(BELL_PAGE_SIZE + 1);
    expect(within(panel).queryByRole('button', { name: 'Załaduj więcej' })).toBeNull();
  });

  it('opens an item, marks it read and closes; "Mark all as read" marks the rest', async () => {
    setup({ first: { items: [item(0), item(1), item(5)], nextBefore: null } });
    fireEvent.click(await screen.findByRole('button', { name: 'Powiadomienia: 2 nieprzeczytane lub czekające na decyzję' }));
    const panel = await screen.findByRole('dialog', { name: 'Powiadomienia' });
    fireEvent.click(await within(panel).findByText('Oznacz wszystko jako przeczytane'));
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/dashboard/inbox/read-all', { filter: 'all', projectId: null }, expect.anything()));

    fireEvent.click(within(panel).getByText('Item 0'));
    expect(navigate).toHaveBeenCalledWith({ to: '/chat/ch0' });
    await waitFor(() => expect(post).toHaveBeenCalledWith('/api/dashboard/inbox/state', { items: [{ id: 'i0', conversationId: 'c0' }], read: true }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
