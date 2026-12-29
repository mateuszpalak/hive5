import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FileItem } from './types';

const get = vi.fn();
const route = vi.hoisted(() => ({ search: {} as Record<string, unknown>, listeners: new Set<() => void>() }));
vi.mock('@/lib/api', () => ({ apiUrl: (p: string) => `http://hive.test${p}` }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/use-debounced')),
  ...(await vi.importActual<object>('@/lib/attachment-src')),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn() },
  useSession: () => ({ org: { id: 'org-1' } }),
  useMediaQuery: () => false,
  useWsEvent: vi.fn(),
}));
vi.mock('@tanstack/react-router', async () => {
  const { useSyncExternalStore } = await import('react');
  const subscribe = (l: () => void) => {
    route.listeners.add(l);
    return () => void route.listeners.delete(l);
  };
  return {
    useSearch: () => useSyncExternalStore(subscribe, () => route.search),
    useRouterState: ({ select }: { select: (s: unknown) => unknown }) => select({ location: { pathname: '/files', search: route.search } }),
    useNavigate:
      () =>
      ({ search }: { search: Record<string, unknown> }) => {
        route.search = search;
        route.listeners.forEach((l) => l());
      },
    Link: ({ children, params, search, to, ...rest }: { children: React.ReactNode; params?: { channelId: string }; search?: Record<string, string>; to: string } & Record<string, unknown>) =>
      params ? (
        <a href={`/chat/${params.channelId}?${new URLSearchParams(search).toString()}`}>{children}</a>
      ) : (
        <a
          {...rest}
          href={to}
          onClick={(e) => {
            e.preventDefault();
            route.search = search ?? {};
            route.listeners.forEach((l) => l());
          }}
        >
          {children}
        </a>
      ),
  };
});

import { FilesPage } from './FilesPage';
import { formatBytes, messageSearch, placeLabel, postedLabel } from './format';

afterEach(() => {
  route.search = {};
  cleanup();
  get.mockReset();
});

const item = (id: string, name: string, mimeType: string, extra: Partial<FileItem> = {}): FileItem => ({
  attachment: { id, name, mimeType, size: 2048, url: `/api/chat/attachments/${id}/${name}`, thumbnailUrl: mimeType.startsWith('image/') ? `/api/chat/attachments/${id}/${name}?thumb=1` : null },
  kind: mimeType.startsWith('image/') ? 'image' : 'document',
  messageId: `m-${id}`,
  threadId: null,
  channel: { id: 'c1', name: 'ogólny', kind: 'public' },
  author: { kind: 'user', id: 'u1' },
  postedAt: '2026-11-20T10:00:00Z',
  ...extra,
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <FilesPage />
    </QueryClientProvider>,
  );
}

describe('FilesPage', () => {
  it('lists files with author and place, filters by type and shows details with a link to the message', async () => {
    get.mockImplementation(async (path: string, _schema: unknown, opts?: { query?: Record<string, unknown> }) => {
      if (path === '/api/chat/directory') return { users: [{ id: 'u1', name: 'Ala Kowalska', avatarUrl: null }], agents: [] };
      if (opts?.query?.['kind'] === 'image') return { attachments: [item('i1', 'ekran.png', 'image/png')], hasMore: false };
      return { attachments: [item('i1', 'ekran.png', 'image/png'), item('d1', 'raport.pdf', 'application/pdf', { threadId: 't1', channel: { id: 'c2', name: '', kind: 'dm' } })], hasMore: false };
    });
    renderPage();
    expect(await screen.findByText('raport.pdf')).toBeTruthy();
    expect(await screen.findByText('Ala Kowalska w wiadomość prywatna')).toBeTruthy();
    expect(screen.getAllByText(/^2 KB · /)).toHaveLength(2);
    expect((screen.getByAltText('ekran.png') as HTMLImageElement).src).toBe('http://hive.test/api/chat/attachments/i1/ekran.png?thumb=1');
    fireEvent.click(screen.getByRole('button', { name: 'Pokaż szczegóły: raport.pdf' }));
    const link = (await screen.findByText('Pokaż w rozmowie')).closest('a');
    expect(link?.getAttribute('href')).toBe('/chat/c2?message=m-d1&thread=t1');
    expect(screen.getByText('application/pdf')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Zamknij' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Obrazy' }));
    await vi.waitFor(() => expect(screen.queryByText('raport.pdf')).toBeNull());
    expect(screen.queryByText(/^2 KB · /)).toBeNull();
    expect(get).toHaveBeenCalledWith('/api/chat/attachments', expect.anything(), { query: { q: undefined, kind: 'image', before: undefined, limit: 40 } });
  });

  it('opens the image preview from the details', async () => {
    get.mockImplementation(async (path: string) => (path === '/api/chat/directory' ? { users: [], agents: [] } : { attachments: [item('i1', 'ekran.png', 'image/png')], hasMore: false }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Pokaż szczegóły: ekran.png' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Podgląd ekran.png' }));
    expect((await screen.findAllByRole('button', { name: 'Pobierz' })).length).toBeGreaterThan(0);
    expect(screen.getAllByAltText('ekran.png').some((img) => (img as HTMLImageElement).src.endsWith('/ekran.png'))).toBe(true);
  });

  it('formats helpers', () => {
    expect(formatBytes(3 * 1024 * 1024)).toBe('3 MB');
    expect(placeLabel({ channel: { id: 'c', name: 'dev', kind: 'private' } })).toBe('#dev');
    expect(messageSearch({ messageId: 'm', threadId: null })).toEqual({ message: 'm' });
    expect(postedLabel('2026-11-26T08:00:00Z', new Date('2026-11-26T12:00:00Z'))).toMatch(/^dziś, /);
  });
});
