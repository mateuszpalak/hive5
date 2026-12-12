import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { draftToInput, emptyDraft, type Draft } from './logic';
import { createTaskPrefill, insertCreateTask, workflowTaskGap } from './needs-task';
import { NeedsTaskWarning } from './NeedsTaskWarning';

const P = '00000000-0000-4000-8000-000000000001';
const W = '00000000-0000-4000-8000-0000000000aa';
const PLAIN = '00000000-0000-4000-8000-0000000000bb';
const workflows = [
  { id: W, name: 'Feature delivery', slug: 'feature-delivery', projectId: null, needsTask: true },
  { id: PLAIN, name: 'Code review', slug: 'code-review-pr', projectId: null, needsTask: false },
];

const linearDraft = (over: Partial<Draft> = {}): Draft => ({
  ...emptyDraft('u1'),
  name: 'Linear to delivery',
  triggerKind: 'poll',
  webhook: { source: 'linear', event: 'issue.created' },
  projectId: P,
  actions: [{ kind: 'run_workflow', workflowId: W }],
  ...over,
});

afterEach(cleanup);

describe('workflowTaskGap', () => {
  it('flags a workflow that needs a task when nothing creates or passes one', () => {
    expect(workflowTaskGap(linearDraft(), 0, workflows)).toBe('no_task');
  });

  it('accepts a task id, an earlier Create task, a task trigger or a workflow without task references', () => {
    expect(workflowTaskGap(linearDraft({ actions: [{ kind: 'run_workflow', workflowId: W, taskId: '{{actions.t.task.id}}' }] }), 0, workflows)).toBeNull();
    expect(
      workflowTaskGap(
        linearDraft({
          actions: [
            { kind: 'create_task', projectId: '', title: 'x' },
            { kind: 'run_workflow', workflowId: W },
          ],
        }),
        1,
        workflows,
      ),
    ).toBeNull();
    expect(workflowTaskGap(linearDraft({ triggerKind: 'event', event: { event: 'task.created' } }), 0, workflows)).toBeNull();
    expect(workflowTaskGap(linearDraft({ actions: [{ kind: 'run_workflow', workflowId: PLAIN }] }), 0, workflows)).toBeNull();
    expect(workflowTaskGap(linearDraft({ actions: [{ kind: 'run_workflow', workflowId: '', workflowSlug: 'feature-delivery' }] }), 0, workflows)).toBe('no_task');
  });

  it('keeps warning while the inserted Create task has no project', () => {
    const fixed = insertCreateTask(linearDraft({ projectId: '' }), 0);
    expect(workflowTaskGap(fixed, 1, workflows)).toBe('no_project');
    const picked = { ...fixed, actions: fixed.actions.map((a) => (a.kind === 'create_task' ? { ...a, projectId: P } : a)) };
    expect(workflowTaskGap(picked, 1, workflows)).toBeNull();
  });
});

describe('insertCreateTask', () => {
  it('inserts a prefilled Create task before Run workflow and links it by task id (Linear)', () => {
    const next = insertCreateTask(linearDraft(), 0);
    expect(draftToInput(next).actions).toEqual([
      {
        id: 'task',
        kind: 'create_task',
        projectId: P,
        title: '{{trigger.payload.issue.identifier}}: {{trigger.payload.issue.title}}',
        description: '{{trigger.payload.data.description}}\n\nLinear: {{trigger.payload.issue.url}}',
        dedupeKey: 'linear:{{trigger.payload.data.id}}',
      },
      { kind: 'run_workflow', workflowId: W, taskId: '{{actions.task.task.id}}' },
    ]);
    expect(workflowTaskGap(next, 1, workflows)).toBeNull();
  });

  it('prefills from GitHub and Sentry payloads and picks a free action id', () => {
    expect(createTaskPrefill({ triggerKind: 'webhook', webhook: { source: 'github', event: 'pull_request.opened' } })).toMatchObject({
      title: '{{trigger.payload.repo}}#{{trigger.payload.pr.number}}: {{trigger.payload.pr.title}}',
      dedupeKey: 'github:{{trigger.payload.external.id}}',
    });
    expect(createTaskPrefill({ triggerKind: 'webhook', webhook: { source: 'sentry', event: 'issue.created' } })).toMatchObject({
      title: '{{trigger.payload.issue.title}}',
      dedupeKey: 'sentry:{{trigger.payload.issue.id}}',
    });
    expect(createTaskPrefill({ triggerKind: 'schedule', webhook: { source: 'linear', event: 'issue.created' } })).toEqual({ title: '{{automation.name}}', description: '' });
    const taken = linearDraft({
      actions: [
        { id: 'task', kind: 'post_message', channelId: P, body: 'hi' },
        { kind: 'run_workflow', workflowId: W },
      ],
    });
    expect(insertCreateTask(taken, 1).actions[1]).toMatchObject({ id: 'task-2', kind: 'create_task' });
    expect(insertCreateTask(taken, 1).actions[2]).toMatchObject({ taskId: '{{actions.task-2.task.id}}' });
  });
});

function Harness({ initial }: { initial: Draft }) {
  const [draft, setDraft] = useState(initial);
  const index = draft.actions.findIndex((a) => a.kind === 'run_workflow');
  return (
    <>
      <NeedsTaskWarning draft={draft} index={index} workflows={workflows} onFix={setDraft} />
      <output data-testid="kinds">{draft.actions.map((a) => a.kind).join(',')}</output>
    </>
  );
}

describe('NeedsTaskWarning', () => {
  it('shows the warning and inserts Create task on click, which clears it', () => {
    render(<Harness initial={linearDraft()} />);
    expect(screen.getByText('Potrzebuje zadania')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dodaj „Utwórz zadanie”' }));
    expect(screen.getByTestId('kinds').textContent).toBe('create_task,run_workflow');
    expect(screen.queryByText('Potrzebuje zadania')).toBeNull();
  });

  it('renders nothing for a workflow without task references', () => {
    render(<Harness initial={linearDraft({ actions: [{ kind: 'run_workflow', workflowId: PLAIN }] })} />);
    expect(screen.queryByText('Potrzebuje zadania')).toBeNull();
  });
});
