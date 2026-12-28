import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Task, TaskConversation } from '@hive/contracts';

let task: Task;
let conversation: TaskConversation | null = null;
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a> }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  HandoffDialog: () => <div>handoff dialog</div>,
  ModuleSlot: () => null,
  platform: {},
}));
vi.mock('./api', () => ({
  useTaskDetail: () => ({ data: { task, conversation, key: 'WEB-1', columns: [], boards: [], comments: [], activity: [] }, isLoading: false, error: null }),
  useUpdateTask: () => ({ mutate: vi.fn() }),
  useDeleteTask: () => ({ mutate: vi.fn(), isPending: false }),
  useAssignees: () => ({ data: { users: [{ kind: 'user', id: 'u1', name: 'Ala Nowak', avatar: null }], agents: [], agentsAvailable: true } }),
}));
vi.mock('./repos', () => ({ useTaskRepos: () => [], RepoSelect: () => null }));
vi.mock('./Comments', () => ({ Comments: () => null }));
vi.mock('./dialogs', () => ({ AssignAgentDialog: () => null, RunWorkflowDialog: ({ open }: { open: boolean }) => (open ? <div>workflow dialog</div> : null) }));

const { TaskDrawer } = await import('./TaskDrawer');

const base = {
  id: 't1',
  projectId: 'p',
  boardId: 'b',
  repoId: null,
  number: 1,
  title: 'Logowanie',
  description: '',
  status: 'todo',
  priority: 'low',
  assignee: null,
  labels: [],
  source: { kind: 'hive' },
  context: {},
  links: [],
  createdBy: { kind: 'user', id: 'u1' },
  createdAt: new Date().toISOString(),
  dueAt: null,
} as unknown as Task;

const open = (over: Partial<Task> = {}, onClose = vi.fn()) => {
  task = { ...base, ...over };
  render(<TaskDrawer taskId="t1" onClose={onClose} labelSuggestions={[]} />);
  return onClose;
};

afterEach(() => {
  cleanup();
  conversation = null;
});

describe('TaskDrawer properties', () => {
  it('folds empty labels and due date into quiet actions that open the fields', () => {
    open();
    expect(screen.queryByRole('combobox', { name: 'Nowa etykieta' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj etykietę' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Nowa etykieta'));
    expect(screen.queryByRole('button', { name: 'Dodaj etykietę' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj termin' }));
    expect(screen.getByRole('dialog', { name: 'Wybierz termin' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Dodaj termin' })).toBeNull();
  });

  it('always shows labels and a due date that are set, and any priority', () => {
    open({ labels: ['bug'], dueAt: '2027-01-10T00:00:00.000Z' });
    expect(screen.getByText('bug')).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Termin: / })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Dodaj (etykietę|termin)$/ })).toBeNull();
    expect((screen.getByLabelText('Priorytet') as HTMLSelectElement).value).toBe('low');
  });

  it('keeps the workflow and the hand-off one click away in the menu', () => {
    const onClose = open();
    expect(screen.getByRole('button', { name: 'Przypisz agentowi' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Więcej akcji' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Więcej akcji' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Uruchom workflow' }));
    expect(screen.getByText('workflow dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Więcej akcji' }));
    fireEvent.click(screen.getByRole('menuitem', { name: 'Zleć wykonanie…' }));
    expect(screen.getByText('handoff dialog')).toBeTruthy();
  });

  it('says who created the task in a quiet line', () => {
    open();
    expect(screen.getByText('Utworzone przez: Ala Nowak · przed chwilą')).toBeTruthy();
  });
});

describe('TaskDrawer conversation (D197)', () => {
  const fromChat: Partial<Task> = {
    context: { conversation: { channelId: 'c', messageId: 'm', threadId: null } },
    links: [
      { kind: 'message', channelId: 'c', messageId: 'm' },
      { kind: 'url', url: 'https://example.com', title: 'Specyfikacja' },
    ],
  };

  it('shows the transcript and the way to the chat to a person who may read it', () => {
    conversation = { readable: true, transcript: 'Ala: premiera w piątek' };
    open(fromChat);
    expect(screen.getByText(/premiera w piątek/)).toBeTruthy();
    expect(screen.getByText('Otwórz w czacie')).toBeTruthy();
    expect(screen.queryByTestId('task-conversation-private')).toBeNull();
  });

  it('shows a note and no link to the chat to a person who may not', () => {
    conversation = { readable: false };
    open(fromChat);
    expect(screen.getByTestId('task-conversation-private').textContent).toContain('nie masz dostępu');
    expect(screen.queryByText('Otwórz w czacie')).toBeNull();
    expect(screen.queryAllByRole('link')).toHaveLength(0);
    expect(screen.getByText('Specyfikacja')).toBeTruthy();
  });
});
