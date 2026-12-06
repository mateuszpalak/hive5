import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { ChannelSummary, ChatMessage } from '../types';

const CH = '11111111-1111-4111-8111-111111111111';
let lastBoard: Record<string, string> = {};
const createTask = vi.fn(async (_id: string, body: Record<string, unknown>) => ({ id: 't1', number: 7, title: String(body['title']) }));
const taskBoards = vi.fn(async (q: { projectId?: string }) => {
  if (q.projectId === 'p1')
    return {
      boards: [
        { id: 'main', name: 'Główna', isDefault: true },
        { id: 'pay', name: 'Płatności', isDefault: false },
        { id: 'bugs', name: 'Bugi', isDefault: false },
      ],
    };
  return { boards: [{ id: 'shop', name: 'Główna', isDefault: true }] };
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
  },
  chatApi: {
    taskOptions: async () => ({ agents: [], workflows: [] }),
    transcript: async () => ({ markdown: 'x', messages: [] }),
    taskBoards: (q: { projectId?: string }) => taskBoards(q),
    createTask: (id: string, body: Record<string, unknown>) => createTask(id, body),
  },
}));

vi.mock('./TranscriptPreview', () => ({ TranscriptPreview: () => null }));

import { CreateTaskDialog } from './CreateTaskDialog';

const message = { id: 'm1', channelId: CH, body: 'Zwroty BLIK nie działają', threadId: null, replyCount: 0 } as unknown as ChatMessage;
const channel = (projectId: string | null) => ({ id: CH, name: 'platnosci', kind: 'public', projectId }) as unknown as ChannelSummary;
const wrap = (ui: ReactElement) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

beforeEach(() => {
  lastBoard = {};
  createTask.mockClear();
  taskBoards.mockClear();
});
afterEach(cleanup);

describe('„Utwórz zadanie z rozmowy” board (PLQ-459)', () => {
  it("starts on the project's default board; the person can change it", async () => {
    wrap(<CreateTaskDialog message={message} channel={channel('p1')} onClose={() => {}} />);
    const board = (await screen.findByLabelText('Tablica')) as HTMLSelectElement;
    await waitFor(() => expect(board.value).toBe('main'));
    // D79: channels have no default board any more, so nothing asks for one
    expect(taskBoards.mock.calls.every(([q]) => !('channelId' in q))).toBe(true);
    fireEvent.change(board, { target: { value: 'bugs' } });
    fireEvent.click(screen.getByRole('button', { name: 'Utwórz zadanie' }));
    await waitFor(() => expect(createTask).toHaveBeenCalled());
    expect(createTask.mock.calls[0]![1]).toMatchObject({ projectId: 'p1', boardId: 'bugs' });
  });

  it('uses the last board and hides the field for a single board', async () => {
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
