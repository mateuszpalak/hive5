import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { setLocalePreference } from '@/lib/i18n';
import { projectTaskStagesResponseSchema, type ProjectTaskStagesResponse, type TaskProgress, type TaskStageView, type TaskWaitingItem } from '@hive/contracts';

const get = vi.fn<(path: string) => Promise<unknown>>();
const listeners = new Map<string, (payload: unknown) => void>();
let detail: unknown;
const PACK = { summary: { total: 3, proven: 2, claimed: 0, failed: 0, notChecked: 1 }, removed: [] as unknown[], unmatched: [] as unknown[] };
const EMPTY_PACK = { ...PACK, summary: { total: 0, proven: 0, claimed: 0, failed: 0, notChecked: 0 } };
let pack = PACK;

vi.mock('@tanstack/react-router', () => ({
  Link: ({ children, to, params, search }: { children: ReactNode; to: string; params: Record<string, string>; search?: { gate?: string } }) => (
    <a href={`${to.replace(/\$(\w+)/, (_, name: string) => params[name] ?? '')}${search?.gate ? `?gate=${search.gate}` : ''}`}>{children}</a>
  ),
}));
vi.mock('@/shell', async () => ({
  ...(await vi.importActual<object>('@/lib/i18n')),
  ...(await vi.importActual<object>('@/lib/plain-text')),
  api: { get: (path: string) => get(path) },
  useWsEvent: (type: string, fn: (payload: unknown) => void) => void listeners.set(type, fn),
}));
vi.mock('../api', () => ({
  wfKeys: { taskStages: (id: string) => ['workflows', 'task-stages', id], taskProgress: (id: string) => ['workflows', 'task-progress', id] },
  useRunDetail: () => ({ data: detail }),
}));
vi.mock('../evidence/api', () => ({ useEvidencePack: () => ({ data: pack }) }));
vi.mock('../evidence/EvidencePack', () => ({ summaryParts: ({ summary }: { summary: { total: number; proven: number } }) => [`${summary.proven}/${summary.total}`] }));

const { useTaskStagesRealtime } = await import('./api');
const { TaskStageBar } = await import('./StageBar');
const { TaskStageChip } = await import('./StageChip');
const { TaskProgressTop } = await import('./TaskProgressTop');
const { TaskResult } = await import('./TaskResult');

const waiting = (over: Partial<TaskWaitingItem>): TaskWaitingItem => ({
  key: 'k',
  kind: 'gate',
  title: 'Release approval',
  mine: true,
  since: '2026-12-28T10:00:00.000Z',
  workflowRunId: 'r1',
  nodeId: 'gate_release',
  agentRunId: null,
  ...over,
});
const progress = (over: Partial<TaskProgress> = {}): TaskProgress => ({
  run: { id: 'r1', workflowName: 'Feature delivery', status: 'blocked', readable: true },
  stages: [
    { stage: 'plan', state: 'done' },
    { stage: 'qa', state: 'waiting' },
    { stage: 'deploy', state: 'todo' },
  ],
  current: { stage: 'qa', state: 'waiting' },
  waiting: [],
  cost: null,
  ...over,
});

let client: QueryClient;
const show = (ui: ReactNode) => render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
const slot = { taskId: 't1', projectId: 'p1' };

beforeEach(() => {
  setLocalePreference('en');
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  get.mockReset();
  detail = undefined;
  pack = PACK;
});
afterEach(() => {
  cleanup();
  setLocalePreference('pl');
  vi.useRealTimers();
});

describe('the strip on the task', () => {
  it('shows only the stages the server gave, each with its state in words', async () => {
    get.mockResolvedValue({ progress: progress() });
    show(<TaskProgressTop {...slot} />);
    expect((await screen.findAllByRole('listitem')).map((li) => li.title)).toEqual(['Plan: done', 'QA: waiting for a person', 'Deploy: not started']);
    expect(screen.getByTestId('task-stage').dataset['tone']).toBe('waiting');
    expect(get).toHaveBeenCalledWith('/api/workflows/tasks/t1/progress');
  });

  it('shows nothing for a task without a workflow', async () => {
    get.mockResolvedValue({ progress: null });
    const { container } = show(
      <>
        <TaskProgressTop {...slot} />
        <TaskResult {...slot} />
      </>,
    );
    await vi.waitFor(() => expect(client.getQueryData(['workflows', 'task-progress', 't1'])).toBeNull());
    expect(container.textContent).toBe('');
  });

  it('links what waits to the place where it is decided, and offers no decision here', async () => {
    get.mockResolvedValue({
      progress: progress({ waiting: [waiting({}), waiting({ key: 'a', kind: null, title: null, mine: false, agentRunId: 'ar1' })] }),
    });
    show(<TaskProgressTop {...slot} />);
    const [mine, theirs] = await screen.findAllByTestId('task-waiting');
    expect(mine!.textContent).toContain('Waiting for you');
    expect(mine!.textContent).toContain('Release approval');
    expect(screen.getByRole('link', { name: 'Open and decide' }).getAttribute('href')).toBe('/workflows/runs/r1?gate=gate_release');
    expect(theirs!.textContent).toBe('Waiting for a personAn agent runOpen');
    expect(screen.getByRole('link', { name: 'Open' }).getAttribute('href')).toBe('/agents/runs/ar1');
    expect(screen.queryByRole('button')).toBeNull();
  });
});

describe('a wait is said once on the task (D209)', () => {
  it('drops the chip next to the stages when the row above names the wait, and reports which runs it names', async () => {
    get.mockResolvedValue({ progress: progress({ waiting: [waiting({})] }) });
    const onWaitingShown = vi.fn();
    const onRunShown = vi.fn();
    show(<TaskProgressTop {...slot} onWaitingShown={onWaitingShown} onRunShown={onRunShown} />);
    await screen.findByTestId('task-waiting');
    expect(screen.queryByTestId('task-stage')).toBeNull();
    expect(screen.getByTestId('task-stages').querySelector('[data-state="waiting"]')).toBeTruthy();
    expect(onWaitingShown).toHaveBeenCalledWith(['r1']);
    expect(onRunShown).toHaveBeenLastCalledWith('r1');
  });

  it('names no run when the progress cannot be loaded, so the task keeps its own badge', async () => {
    get.mockRejectedValue(new Error('offline'));
    const onWaitingShown = vi.fn();
    show(<TaskProgressTop {...slot} onWaitingShown={onWaitingShown} />);
    await vi.waitFor(() => expect(onWaitingShown).toHaveBeenCalledWith([]));
  });

  it('keeps the chip when only another run waits above, and for a stage on hold', async () => {
    get.mockResolvedValue({ progress: progress({ waiting: [waiting({ workflowRunId: 'r2' })] }) });
    show(<TaskProgressTop {...slot} />);
    expect(await screen.findByTestId('task-stage')).toBeTruthy();
    cleanup();
    client.clear();
    get.mockResolvedValue({ progress: progress({ current: { stage: 'qa', state: 'blocked' }, waiting: [waiting({})] }) });
    show(<TaskProgressTop {...slot} />);
    expect(await screen.findByTestId('task-stage')).toBeTruthy();
  });
});

describe('empty evidence and cost on the task (D209)', () => {
  const cost = { costUsd: 0, partial: false, countedRuns: 1, hiddenRuns: 0 };
  const settled = () => vi.waitFor(() => expect(client.getQueryData(['workflows', 'task-progress', 't1'])).toBeTruthy());

  it('are left out', async () => {
    pack = EMPTY_PACK;
    get.mockResolvedValue({ progress: progress({ cost }) });
    const { container } = show(<TaskResult {...slot} />);
    await settled();
    expect(container.textContent).toBe('');
  });

  it.each([{ partial: true }, { hiddenRuns: 2 }, { costUsd: 0.001 }])('the cost stays when it says something: %o', async (over) => {
    get.mockResolvedValue({ progress: progress({ cost: { ...cost, ...over } }) });
    show(<TaskResult {...slot} />);
    expect(await screen.findByText('Cost so far')).toBeTruthy();
  });

  it('evidence without a criterion stays when a proof belongs to a removed one', async () => {
    pack = { ...EMPTY_PACK, unmatched: [{}] };
    get.mockResolvedValue({ progress: progress() });
    show(<TaskResult {...slot} />);
    expect(await screen.findByText('Evidence')).toBeTruthy();
  });
});

describe('result, evidence and cost on the task', () => {
  const step = { id: 's', nodeId: 'tests', nodeKind: 'agent', status: 'succeeded', attempt: 1, finishedAt: '2026-12-28T10:00:00.000Z', output: { result: '**All** tests passed' } };

  it('shows them to the people of the run', async () => {
    detail = {
      run: { status: 'blocked', steps: [step] },
      graph: { nodes: [{ id: 'tests', label: 'Acceptance tests' }], edges: [] },
      artifacts: [
        { id: 'a1', title: 'Notes', name: 'notes', docId: null },
        { id: 'a2', title: 'PRD', name: 'prd', docId: 'd1' },
      ],
    };
    get.mockResolvedValue({ progress: progress({ cost: { costUsd: 1.75, partial: true, countedRuns: 2, hiddenRuns: 1 } }) });
    show(<TaskResult {...slot} />);
    expect(await screen.findByText('All tests passed')).toBeTruthy();
    expect(screen.getByText('From step: Acceptance tests')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Notes' })).toBeTruthy();
    expect(screen.queryByText('PRD')).toBeNull();
    expect(screen.getByRole('link', { name: '2/3' }).getAttribute('href')).toBe('/workflows/runs/r1');
    expect(screen.getByText('≥ $1.75')).toBeTruthy();
    expect(screen.getByText('1 agent run of someone else is not counted')).toBeTruthy();
  });

  it('asks for neither the result nor the evidence of a run the viewer may not read', async () => {
    detail = { run: { status: 'blocked', steps: [step] }, graph: { nodes: [], edges: [] }, artifacts: [] };
    get.mockResolvedValue({ progress: progress({ run: { id: 'r1', workflowName: 'Feature delivery', status: 'blocked', readable: false } }) });
    const { container } = show(<TaskResult {...slot} />);
    await vi.waitFor(() => expect(client.getQueryData(['workflows', 'task-progress', 't1'])).toBeTruthy());
    expect(container.textContent).toBe('');
  });
});

describe('the chip on a card', () => {
  const stages: ProjectTaskStagesResponse['stages'] = { t1: { stage: 'build', state: 'working' }, t2: { stage: null, state: 'waiting' }, t3: { stage: 'pr', state: 'open' } };

  it('asks once for a whole board', async () => {
    get.mockResolvedValue({ stages });
    show(Array.from({ length: 200 }, (_, i) => <TaskStageChip key={i} projectId="p1" taskId={`t${i}`} />));
    expect((await screen.findAllByTestId('task-stage')).map((chip) => `${chip.textContent} ${chip.dataset['tone']}`)).toEqual([
      'Build: in progress working',
      'Waiting for a person waiting',
      'PR: open review',
    ]);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('gathers a burst of run events into one refresh', async () => {
    get.mockResolvedValue({ stages });
    const Realtime = () => {
      useTaskStagesRealtime();
      return null;
    };
    show(
      <>
        <Realtime />
        <TaskStageChip {...slot} />
      </>,
    );
    await screen.findByText('Build: in progress');
    vi.useFakeTimers();
    for (let i = 0; i < 20; i++) listeners.get('workflow.run.updated')!({ run: { taskId: 't1' } });
    listeners.get('workflow.run.updated')!({ run: { taskId: null } });
    await act(() => vi.advanceTimersByTimeAsync(3_000));
    expect(get).toHaveBeenCalledTimes(2);
  });
});

describe('the bar on a card (D207)', () => {
  const all: TaskStageView[] = [
    { stage: 'plan', state: 'done' },
    { stage: 'build', state: 'done' },
    { stage: 'review', state: 'working' },
    { stage: 'deploy', state: 'todo' },
  ];
  const looks = (bar: HTMLElement) => [...bar.children].map((s) => `${(s as HTMLElement).dataset['stage']}:${(s as HTMLElement).dataset['look']}`);
  const barOf = async (stages: TaskStageView[]) => {
    get.mockResolvedValue({ stages: {}, allStages: { t1: stages } });
    show(<TaskStageBar {...slot} />);
    return screen.findByRole('img');
  };

  it('has one segment per stage, names them on hover and counts the done ones in words', async () => {
    const bar = await barOf(all);
    expect(looks(bar)).toEqual(['plan:done', 'build:done', 'review:current', 'deploy:empty']);
    expect(bar.getAttribute('aria-label')).toBe('2 of 4 stages done');
    expect(bar.title.split('\n')).toEqual(['Plan: done', 'Build: done', 'Review: in progress', 'Deploy: not started']);
    expect(bar.textContent).toBe('');
  });

  it('says it in Polish', async () => {
    setLocalePreference('pl');
    const bar = await barOf(all);
    expect(bar.getAttribute('aria-label')).toBe('Gotowe: 2 z 4 etapów');
    expect(bar.title.split('\n')[2]).toBe('Przegląd: w toku');
  });

  it.each(['working', 'waiting', 'blocked', 'failed', 'stopped', 'open', 'closed'] as const)('marks a stage that is %s as current, never as done', async (state) => {
    const bar = await barOf([{ stage: 'pr', state }]);
    expect(looks(bar)).toEqual(['pr:current']);
    expect(bar.getAttribute('aria-label')).toBe('0 of 1 stage done');
  });

  it('keeps a skipped stage empty and does not count it as done', async () => {
    const bar = await barOf([
      { stage: 'plan', state: 'skipped' },
      { stage: 'build', state: 'done' },
    ]);
    expect(looks(bar)).toEqual(['plan:empty', 'build:done']);
    expect(bar.getAttribute('aria-label')).toBe('1 of 2 stages done');
  });

  it('shares the one request with the chip, and shows no bar for a task without stages', async () => {
    get.mockResolvedValue({ stages: { t1: { stage: 'review', state: 'working' } }, allStages: { t1: all, t2: [] } });
    show(
      ['t1', 't2', 't3'].map((taskId) => (
        <div key={taskId}>
          <TaskStageChip projectId="p1" taskId={taskId} />
          <TaskStageBar projectId="p1" taskId={taskId} />
        </div>
      )),
    );
    expect(await screen.findAllByTestId('task-stage')).toHaveLength(1);
    expect(screen.getAllByTestId('task-stage-bar')).toHaveLength(1);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('shows the chip alone when an older server sends no stages', async () => {
    get.mockResolvedValue(projectTaskStagesResponseSchema.parse({ stages: { t1: { stage: 'build', state: 'working' } } }));
    show(
      <>
        <TaskStageChip {...slot} />
        <TaskStageBar {...slot} />
      </>,
    );
    expect(await screen.findByTestId('task-stage')).toBeTruthy();
    expect(screen.queryByTestId('task-stage-bar')).toBeNull();
  });
});
