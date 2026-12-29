import { describe, expect, it, vi } from 'vitest';
import type { Task } from '@hive/contracts';

vi.mock('@/shell', async () => ({ ...(await vi.importActual<object>('@/lib/i18n')), useSession: () => ({}) }));
vi.mock('./api', () => ({ useBoard: () => ({}), useAllBoards: () => [] }));
const { matchesView, taskViewCounts, validateTasksSearch } = await import('./views');
const { cardLive } = await import('./format');
const { columnColor } = await import('./Board');

const task = (over: Partial<Task>): Task => ({ id: 't', assignee: null, context: {}, source: { kind: 'hive' }, ...over }) as Task;

describe('task views', () => {
  it('keeps only known views and sources from the URL', () => {
    expect(validateTasksSearch({ view: 'mine', source: 'sentry' })).toEqual({ view: 'mine', source: 'sentry' });
    expect(validateTasksSearch({ view: 'everything', source: 'jira' })).toEqual({});
  });

  it('matches my tasks, agent tasks and tasks from a conversation', () => {
    const mine = task({ assignee: { kind: 'user', id: 'me' } });
    const agent = task({ assignee: { kind: 'agent', id: 'a1' } });
    const chat = task({ context: { conversation: { channelId: 'c', messageId: 'm', threadId: null } } as Task['context'] });
    expect(matchesView(mine, 'mine', 'me')).toBe(true);
    expect(matchesView(agent, 'mine', 'me')).toBe(false);
    expect(matchesView(agent, 'agents', 'me')).toBe(true);
    expect(matchesView(chat, 'conversations', 'me')).toBe(true);
    expect(matchesView(mine, undefined, 'me')).toBe(true);
    const counts = taskViewCounts([mine, agent, chat, task({ source: { kind: 'sentry', externalId: 'x' } })], 'me');
    expect(counts).toMatchObject({ mine: 1, agents: 1, conversations: 1, sentry: 1, linear: 0 });
  });

  it('says on the card who works and what waits for a person', () => {
    const run = (status: string) => ({ runId: 'r', agentId: 'a', agentName: 'Bug Triager', status, startedAt: '', startedBy: { kind: 'system' } });
    expect(cardLive(task({ context: { agentRuns: [run('running')] } }))).toEqual({ tone: 'working', agentName: 'Bug Triager' });
    expect(cardLive(task({ context: { agentRuns: [run('running'), run('blocked')] } }))?.tone).toBe('waiting');
    expect(cardLive(task({ context: { agentRuns: [run('succeeded')] } }))).toBeNull();
    expect(cardLive(task({ context: { conversation: { channelId: 'c', messageId: 'm', threadId: null } } as Task['context'] }))).toBeNull();
  });

  it('draws default column colours with the status tokens and keeps custom colours', () => {
    expect(columnColor({ key: 'in_progress', color: '#f59e0b', isDone: false })).toBe('var(--color-working)');
    expect(columnColor({ key: 'in_progress', color: '#ff0000', isDone: false })).toBe('#ff0000');
    expect(columnColor({ key: 'shipped', color: null, isDone: true })).toBe('var(--color-done)');
  });
});
