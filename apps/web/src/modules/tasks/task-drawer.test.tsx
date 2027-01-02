import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Task, TaskConversation, TaskLinkInfo } from '@hive/contracts';

let task: Task;
let conversation: TaskConversation | null = null;
let linkInfo: Record<string, TaskLinkInfo> = {};
let progressSlot = false;
let waitingShown: string[] | null = null;
let runShown: string | null = null;
let activity: object[] = [];
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children: React.ReactNode }) => <a href="/">{children}</a> }));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  useAgentList: () => ({ data: [], isLoading: false }),
  ...(await vi.importActual<object>('@/lib/plain-text')),
  HandoffDialog: () => <div>handoff dialog</div>,
  slotEntries: () => (progressSlot ? [{ id: 'progress' }] : []),
  ModuleSlot: ({ name, props }: { name: string; props: { onWaitingShown?: (ids: string[]) => void; onRunShown?: (id: string | null) => void } }) => {
    useEffect(() => {
      if (name === 'task.top' && waitingShown) props.onWaitingShown?.(waitingShown);
      if (name === 'task.top') props.onRunShown?.(runShown);
    }, [name, props]);
    return null;
  },
  platform: {},
}));
vi.mock('./api', () => ({
  useTaskDetail: () => ({ data: { task, conversation, linkInfo, key: 'WEB-1', columns: [], boards: [], comments: [], activity }, isLoading: false, error: null }),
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
  linkInfo = {};
  progressSlot = false;
  waitingShown = null;
  runShown = null;
  activity = [];
  conversation = null;
});

const unfold = (name: RegExp) => fireEvent.click(screen.getByRole('button', { name }));

describe('TaskDrawer order (PLQ-974)', () => {
  const primary = () => screen.getByRole('button', { name: 'Przypisz agentowi' }).getAttribute('data-variant') ?? screen.getByRole('button', { name: 'Przypisz agentowi' }).className;

  it('has the state in view and the details folded with their values in one line', () => {
    open({ labels: ['bug'] });
    expect(screen.getByLabelText('Status')).toBeTruthy();
    expect(screen.queryByLabelText('Priorytet')).toBeNull();
    expect(screen.getByRole('button', { name: /^Szczegóły/ }).textContent).toContain('bug');
  });

  it('points to the agent only while nobody is on the task', () => {
    open();
    const nobody = primary();
    cleanup();
    open({ assignee: { kind: 'user', id: 'u1' } });
    expect(primary()).not.toBe(nobody);
  });
});

describe('TaskDrawer properties', () => {
  it('folds empty labels and due date into quiet actions that open the fields', () => {
    open();
    unfold(/^Szczegóły/);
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
    unfold(/^Szczegóły/);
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
    unfold(/^Aktywność/);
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

describe('TaskDrawer says once that a run waits (D209)', () => {
  const withRun: Partial<Task> = { links: [{ kind: 'workflow_run', runId: 'r1' }] };
  const openWith = (info: Partial<TaskLinkInfo>, shown: string[] | null) => {
    linkInfo = { r1: { title: 'Dostarczenie funkcji', runStatus: 'blocked', ...info } as TaskLinkInfo };
    progressSlot = true;
    waitingShown = shown;
    open(withRun);
    expect(screen.getByText('Dostarczenie funkcji')).toBeTruthy();
  };

  it('leaves the state out under Context when the top of the task names that run', () => {
    openWith({}, ['r1']);
    expect(screen.queryByText('Czeka na człowieka')).toBeNull();
  });

  it('keeps it when the top does not name that run', () => {
    openWith({}, ['other']);
    expect(screen.getByText('Czeka na człowieka')).toBeTruthy();
  });

  it('does not show it and take it away while the top still loads', () => {
    openWith({}, null);
    expect(screen.queryByText('Czeka na człowieka')).toBeNull();
  });

  it('keeps it when no module shows the progress', () => {
    linkInfo = { r1: { title: 'Dostarczenie funkcji', runStatus: 'blocked' } as TaskLinkInfo };
    open(withRun);
    expect(screen.getByText('Czeka na człowieka')).toBeTruthy();
  });

  it('never drops a run on hold or a failed one', () => {
    openWith({ onHold: true } as Partial<TaskLinkInfo>, ['r1']);
    expect(document.querySelector('[data-tone="warning"]')).toBeTruthy();
    cleanup();
    openWith({ runStatus: 'failed' }, ['r1']);
    expect(document.querySelector('[data-tone="danger"]')).toBeTruthy();
  });
});

describe('TaskDrawer shows each link once (PLQ-964)', () => {
  const url = 'https://linear.app/plq/issue/PLQ-531/x';

  it('has the source only in the header, named with its number', () => {
    open({ source: { kind: 'linear', url } as Task['source'], context: { linear: { identifier: 'PLQ-531' } } as Task['context'], links: [{ kind: 'url', url, title: 'Linear PLQ-531' }] });
    expect(screen.getAllByText('Linear PLQ-531')).toHaveLength(1);
    expect(screen.queryByText('z Linear')).toBeNull();
    expect(screen.queryByText('Kontekst')).toBeNull();
  });

  it('does not list the message the conversation starts from, but lists another one of that channel', () => {
    conversation = { readable: true, transcript: 'Ala: premiera' };
    const link = (messageId: string) => ({ kind: 'message', channelId: 'c', messageId }) as const;
    open({ context: { conversation: { channelId: 'c', messageId: 'm', threadId: null } }, links: [link('m'), link('m2')] });
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });

  it('leaves out the workflow run whose stages are at the top, unless it says something the top does not', () => {
    const links: Task['links'] = [{ kind: 'workflow_run', runId: 'r1' }];
    linkInfo = { r1: { title: 'Dostarczenie funkcji', runStatus: 'blocked' } as TaskLinkInfo };
    progressSlot = true;
    runShown = 'r1';
    waitingShown = ['r1'];
    open({ links });
    expect(screen.queryByText('Dostarczenie funkcji')).toBeNull();
    cleanup();
    linkInfo = { r1: { title: 'Dostarczenie funkcji', runStatus: 'failed' } as TaskLinkInfo };
    open({ links });
    expect(screen.getByText('Dostarczenie funkcji')).toBeTruthy();
  });

  it('says who created the task once: in the history, or under it when the history does not reach that far', () => {
    activity = [{ id: 'a1', kind: 'created', actor: { kind: 'user', id: 'u1' }, data: {}, createdAt: new Date().toISOString() }];
    open();
    unfold(/^Aktywność/);
    expect(screen.queryByText(/^Utworzone przez/)).toBeNull();
  });
});

describe('TaskDrawer description (PLQ-967)', () => {
  it('opens a collapsible section without starting to edit, and edits the untouched text on a click elsewhere', () => {
    const description = 'Wstęp\n\n+++ Zasady\n\nTreść\n\n+++';
    open({ description });
    fireEvent.click(screen.getByText('Zasady'));
    expect(document.querySelector('details')!.open).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'Opis' })).toBeNull();
    fireEvent.click(screen.getByText('Wstęp'));
    expect((screen.getByRole('textbox', { name: 'Opis' }) as HTMLTextAreaElement).value).toBe(description);
  });
});
