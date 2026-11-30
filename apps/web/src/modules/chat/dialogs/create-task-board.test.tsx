import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { ChannelSummary, ChatMessage } from '../types';

const CH = '11111111-1111-4111-8111-111111111111';
let channelBoard: unknown = { channelId: CH, boardId: 'pay', projectId: 'p1', boardName: 'Płatności' };
let lastBoard: Record<string, string> = {};
const createTask = vi.fn(async (_id: string, body: Record<string, unknown>) => ({ id: 't1', number: 7, title: String(body['title']) }));
const taskBoards = vi.fn(async (q: { projectId?: string; channelId?: string }) => {
  if (q.channelId) return { boards: [], channelBoard };
  if (q.projectId === 'p1')
    return {
      boards: [
        { id: 'main', name: 'Główna', isDefault: true },
        { id: 'pay', name: 'Płatności', isDefault: false },
        { id: 'bugs', name: 'Bugi', isDefault: false },
      ],
      channelBoard: null,
    };
  return { boards: [{ id: 'shop', name: 'Główna', isDefault: true }], channelBoard: null };
});

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useSession: () => ({
    org: { id: 'o1' },
    project: { id: 'p2' },
    projects: [
      { id: 'p1', name: 'Platforma' },
      { id: 'p2', name: 'Sklep' },
    ],
    settings: { tasks: { lastBoard } },
  }),
  useServerCapability: () => true,
}));
vi.mock('../api', () => ({
  chatKeys: {
    taskOptions: (o: string) => ['chat', 'task-options', o],
    transcript: (id: string, t: boolean) => ['chat', 'transcript', id, t],
    taskBoards: (o: string, p: string) => ['chat', 'task-boards', o, 'project', p],
    channelBoard: (o: string, c: string) => ['chat', 'task-boards', o, 'channel', c],
  },
  chatApi: {
    taskOptions: async () => ({ agents: [], workflows: [] }),
    transcript: async () => ({ markdown: 'x', messages: [] }),
    taskBoards: (q: { projectId?: string; channelId?: string }) => taskBoards(q),
    createTask: (id: string, body: Record<string, unknown>) => createTask(id, body),
  },
}));

vi.mock('./TranscriptPreview', () => ({ TranscriptPreview: () => null }));

import { CreateTaskDialog } from './CreateTaskDialog';

const message = { id: 'm1', channelId: CH, body: 'Zwroty BLIK nie działają', threadId: null, replyCount: 0 } as unknown as ChatMessage;
const channel = (projectId: string | null) => ({ id: CH, name: 'platnosci', kind: 'public', projectId }) as unknown as ChannelSummary;
const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  channelBoard = { channelId: CH, boardId: 'pay', projectId: 'p1', boardName: 'Płatności' };
  lastBoard = {};
  createTask.mockClear();
});
afterEach(cleanup);

describe('„Utwórz zadanie z rozmowy” board (PLQ-459)', () => {
  it('starts on the channel board and sends it', async () => {
    wrap(<CreateTaskDialog message={message} channel={channel('p1')} onClose={() => {}} />);
    const board = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await waitFor(() => expect(board.value).toBe('pay'));
    expect(screen.getByText('Domyślna tablica tego kanału.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz zadanie' }));
    await waitFor(() => expect(createTask).toHaveBeenCalled());
    expect(createTask.mock.calls[0]![1]).toMatchObject({ projectId: 'p1', boardId: 'pay' });
  });

  it('follows the channel board into its project on a channel without a project; the person can change the board', async () => {
    wrap(<CreateTaskDialog message={message} channel={channel(null)} onClose={() => {}} />);
    const board = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await waitFor(() => expect(board.value).toBe('pay'));
    expect((screen.getByLabelText('Projekt') as HTMLSelectElement).value).toBe('p1');
    fireEvent.change(board, { target: { value: 'bugs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz zadanie' }));
    await waitFor(() => expect(createTask).toHaveBeenCalled());
    expect(createTask.mock.calls[0]![1]).toMatchObject({ projectId: 'p1', boardId: 'bugs' });
  });

  it('starts on the channel board again after a changed board, a close and a reopen', async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const ui = (m: ChatMessage | null) => (
      <QueryClientProvider client={client}>
        <CreateTaskDialog message={m} channel={channel('p1')} onClose={() => {}} />
      </QueryClientProvider>
    );
    const view = render(ui(message));
    const board = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await waitFor(() => expect(board.value).toBe('pay'));
    fireEvent.change(board, { target: { value: 'bugs' } });
    expect(board.value).toBe('bugs');
    view.rerender(ui(null));
    view.rerender(ui({ ...message, id: 'm2' } as ChatMessage));
    const again = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await waitFor(() => expect(again.value).toBe('pay'));
  });

  it('uses the last board without a channel board and hides the field for a single board', async () => {
    channelBoard = null;
    lastBoard = { p1: 'bugs' };
    const first = wrap(<CreateTaskDialog message={message} channel={channel('p1')} onClose={() => {}} />);
    const board = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await waitFor(() => expect(board.value).toBe('bugs'));
    first.unmount();

    wrap(<CreateTaskDialog message={message} channel={channel('p2')} onClose={() => {}} />);
    await screen.findByLabelText('Projekt');
    await waitFor(() => expect(taskBoards).toHaveBeenCalledWith({ projectId: 'p2' }));
    expect(screen.queryByLabelText('Tablica')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz zadanie' }));
    await waitFor(() => expect(createTask).toHaveBeenCalled());
    expect(createTask.mock.calls[0]![1]).toMatchObject({ projectId: 'p2' });
    expect(createTask.mock.calls[0]![1]['boardId']).toBeUndefined();
  });
});
