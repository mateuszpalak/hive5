import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';

const CH = '11111111-1111-4111-8111-111111111111';
let supported = true;
let response: { channelBoard: unknown; canManage: boolean } = { channelBoard: null, canManage: true };
const get = vi.fn(async (url: string) => {
  if (url.endsWith('/board')) return response;
  if (url === '/api/tasks/projects/p1/boards')
    return {
      boards: [
        { id: 'main', name: 'Główna' },
        { id: 'pay', name: 'Płatności' },
      ],
    };
  return { boards: [{ id: 'shop', name: 'Sklep główna' }] };
});
const put = vi.fn(async (_url: string, body: { boardId: string | null }) => ({
  channelBoard: body.boardId ? { channelId: CH, boardId: body.boardId, projectId: 'p1', boardName: 'Płatności' } : null,
  canManage: true,
}));

vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  api: { get: (url: string) => get(url), put: (url: string, body: { boardId: string | null }) => put(url, body) },
  useServerCapability: () => supported,
  useSession: () => ({
    project: { id: 'p2' },
    projects: [
      { id: 'p1', name: 'Platforma', archivedAt: null },
      { id: 'p2', name: 'Sklep', archivedAt: null },
    ],
  }),
  useWsEvent: () => {},
}));

import { channelBoardProject, ChannelBoardOptions } from './channel-board';

const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const open = () => fireEvent.click(screen.getByRole('button', { name: /Domyślna tablica/ }));

beforeEach(() => {
  localStorage.clear();
  supported = true;
  response = { channelBoard: null, canManage: true };
  get.mockClear();
  put.mockClear();
});
afterEach(cleanup);

describe('ChannelBoardOptions (PLQ-459)', () => {
  it('sets the board of a project channel from its boards', async () => {
    wrap(<ChannelBoardOptions channelId={CH} channelName="platnosci" canWrite archived={false} projectId="p1" />);
    open();
    const select = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await screen.findByRole('option', { name: 'Płatności' });
    // a project channel has no project picker
    expect(screen.queryByLabelText('Projekt')).toBeNull();
    fireEvent.change(select, { target: { value: 'pay' } });
    await waitFor(() => expect(put).toHaveBeenCalledWith(`/api/tasks/channels/${CH}/board`, { boardId: 'pay' }));
    expect(await screen.findByText('Płatności', { selector: '[data-tone]' })).toBeTruthy();
  });

  it('offers a project picker on a channel without a project and only reads for non-managers', async () => {
    const first = wrap(<ChannelBoardOptions channelId={CH} channelName="ogolny" canWrite archived={false} projectId={null} />);
    open();
    expect(((await screen.findByLabelText('Projekt')) as HTMLSelectElement).value).toBe('p2');
    await screen.findByRole('option', { name: 'Sklep główna' });
    first.unmount();
    localStorage.clear();

    response = { channelBoard: { channelId: CH, boardId: 'pay', projectId: 'p1', boardName: 'Płatności' }, canManage: false };
    wrap(<ChannelBoardOptions channelId={CH} channelName="ogolny" canWrite archived={false} projectId={null} />);
    open();
    expect(await screen.findByText('Płatności (Platforma)')).toBeTruthy();
    expect(screen.queryByLabelText('Tablica')).toBeNull();
  });

  it('renders nothing without the capability or in an archived channel', () => {
    supported = false;
    const { container } = wrap(<ChannelBoardOptions channelId={CH} channelName="x" canWrite archived={false} projectId="p1" />);
    expect(container.textContent).toBe('');
    supported = true;
    const archived = wrap(<ChannelBoardOptions channelId={CH} channelName="x" canWrite={false} archived projectId="p1" />);
    expect(archived.container.textContent).toBe('');
  });

  it('picks the project whose boards are listed', () => {
    const projects = [{ id: 'p1' }, { id: 'p2' }];
    const board = { channelId: CH, boardId: 'pay', projectId: 'p1', boardName: 'Płatności' };
    expect(channelBoardProject({ channelProjectId: 'p2', channelBoard: board, currentProjectId: null, projects })).toBe('p2');
    expect(channelBoardProject({ channelProjectId: null, channelBoard: board, currentProjectId: 'p2', projects })).toBe('p1');
    expect(channelBoardProject({ channelProjectId: null, channelBoard: null, currentProjectId: 'p2', projects })).toBe('p2');
    expect(channelBoardProject({ channelProjectId: null, channelBoard: null, currentProjectId: 'gone', projects })).toBe('p1');
    expect(channelBoardProject({ channelProjectId: null, channelBoard: null, currentProjectId: null, projects: [] })).toBeNull();
  });
});
