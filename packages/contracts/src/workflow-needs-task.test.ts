import { describe, expect, it } from 'vitest';
import type { JsonObject } from './primitives.ts';
import { workflowNeedsTask } from './workflow-needs-task.ts';

const graphWith = (...configs: JsonObject[]) => ({
  nodes: [
    { id: 'start', kind: 'start' as const, label: 'Start', position: { x: 0, y: 0 }, config: {} },
    ...configs.map((config, i) => ({ id: `n${i}`, kind: 'agent' as const, label: 'Step', position: { x: 0, y: 0 }, config })),
  ],
});

describe('workflowNeedsTask', () => {
  it('is true when a step template reads the task', () => {
    expect(workflowNeedsTask(graphWith({ instruction: 'Prepare a PRD for "{{task.title}}"' }))).toBe(true);
    expect(workflowNeedsTask(graphWith({ instruction: '{{ task.description | default:"none" }}' }))).toBe(true);
    expect(workflowNeedsTask(graphWith({ artifact: { key: 'prd', title: 'PRD: {{task.title}}' } }))).toBe(true);
    expect(workflowNeedsTask(graphWith({ inputs: [{ text: "{{ task['title'] }}" }] }))).toBe(true);
  });

  it('is false when no template reads the task', () => {
    expect(workflowNeedsTask(graphWith({ instruction: 'Review {{inputs.prUrl}} for the project {{project.name}}' }))).toBe(false);
    expect(workflowNeedsTask(graphWith({ instruction: 'Write the task.title down', workspace: 'task_worktree' }))).toBe(false);
    expect(workflowNeedsTask(graphWith({ instruction: '{{nodes.task.output.result}} and {{steps.subtask.output}}' }))).toBe(false);
    expect(workflowNeedsTask({ nodes: [] })).toBe(false);
  });
});
