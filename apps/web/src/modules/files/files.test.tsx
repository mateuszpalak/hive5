import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { FileItem } from './types';

const get = vi.fn();
// the type filter lives in `?kind=` (a tab, D59): a tiny router stand-in that re-renders on navigate
const route = vi.hoisted(() => ({ search: {} as Record<string, unknown>, listeners: new Set<() => void>() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn() },
  apiUrl: (p: string) => `http://hive.test${p}`,
  platform: { isNative: false, token: () => null, openExternal: vi.fn() },
  useSession: () => ({ org: { id: 'org-1' } }),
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
    // the message links (params) and the type tabs (NavTabs: `to` + `search`, navigate on click)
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
  it('lists files with author, place and a link to the message; filters by type', async () => {
    get.mockImplementation(async (path: string, opts?: { query?: Record<string, unknown> }) => {
      if (path === '/api/chat/directory') return { users: [{ id: 'u1', name: 'Ala Kowalska', avatarUrl: null }], agents: [] };
      if (opts?.query?.['kind'] === 'image') return { attachments: [item('i1', 'ekran.png', 'image/png')], hasMore: false };
      return { attachments: [item('i1', 'ekran.png', 'image/png'), item('d1', 'raport.pdf', 'application/pdf', { threadId: 't1', channel: { id: 'c2', name: '', kind: 'dm' } })], hasMore: false };
    });
    renderPage();
    expect(await screen.findByText('raport.pdf')).toBeTruthy();
    expect(await screen.findByText('Ala Kowalska · wiadomość prywatna')).toBeTruthy();
    const links = screen.getAllByText('Pokaż w rozmowie').map((el) => el.closest('a')!.getAttribute('href'));
    expect(links).toContain('/chat/c2?message=m-d1&thread=t1');
    expect((screen.getByAltText('ekran.png') as HTMLImageElement).src).toBe('http://hive.test/api/chat/attachments/i1/ekran.png?thumb=1');
    // D69: every view but Images is one grouped list; Images keeps the picture grid
    expect(screen.getByRole('list', { name: 'Pliki' }).hasAttribute('data-list-group')).toBe(true);
    fireEvent.click(screen.getByRole('tab', { name: 'Obrazy' }));
    await vi.waitFor(() => expect(screen.queryByText('raport.pdf')).toBeNull());
    expect(screen.getByRole('list', { name: 'Pliki' }).hasAttribute('data-list-group')).toBe(false);
    expect(get).toHaveBeenCalledWith('/api/chat/attachments', { query: { q: undefined, kind: 'image', before: undefined, limit: 40 } });
  });

  it('opens the image preview', async () => {
    get.mockImplementation(async (path: string) => (path === '/api/chat/directory' ? { users: [], agents: [] } : { attachments: [item('i1', 'ekran.png', 'image/png')], hasMore: false }));
    renderPage();
    fireEvent.click(await screen.findByRole('button', { name: 'Podgląd ekran.png' }));
    expect(await screen.findByRole('button', { name: 'Pobierz' })).toBeTruthy();
    expect(screen.getAllByAltText('ekran.png').some((img) => (img as HTMLImageElement).src.endsWith('/ekran.png'))).toBe(true);
  });

  it('formats helpers', () => {
    expect(formatBytes(3 * 1024 * 1024)).toBe('3 MB');
    expect(placeLabel({ channel: { id: 'c', name: 'dev', kind: 'private' } })).toBe('#dev');
    expect(messageSearch({ messageId: 'm', threadId: null })).toEqual({ message: 'm' });
    expect(postedLabel('2026-11-26T08:00:00Z', new Date('2026-11-26T12:00:00Z'))).toMatch(/^dziś, /);
  });
});
