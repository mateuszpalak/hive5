import { WORK_STREAM_LIMITS, type ProjectRepo, type WorkStreamPlanTask } from '@hive/contracts';
import { promptLine, quotedData } from '../../../sdk.ts';
import type { PlanScope } from './plan.ts';

const taskText = (t: WorkStreamPlanTask): string => [`Title: ${t.title}`, '', t.description, '', 'Acceptance criteria:', ...t.acceptanceCriteria.map((c) => `- ${c}`)].join('\n');

export const boardDescription = (t: WorkStreamPlanTask): string => [t.description, '', '**Acceptance criteria**', '', ...t.acceptanceCriteria.map((c) => `- ${c}`)].join('\n');

export function plannerPrompt(input: { goal: string; scope: PlanScope; previous: readonly WorkStreamPlanTask[]; locked: readonly WorkStreamPlanTask[]; instruction: string | null }): string {
  const { scope, locked, previous } = input;
  const agentSlug = (id: string) => scope.agents.find((a) => a.id === id)?.slug ?? 'unavailable';
  const repoSlug = (id: string | null) => scope.repos.find((r) => r.id === id)?.slug ?? null;
  const wire = (tasks: readonly WorkStreamPlanTask[]) =>
    JSON.stringify({ tasks: tasks.map(({ agentId, repoId, ...t }) => ({ ...t, agent: agentSlug(agentId), repository: repoSlug(repoId) })) }, null, 2);
  const open = previous.filter((t) => !locked.some((l) => l.key === t.key));
  return [
    'Split the goal below into tasks that agents can carry out in parallel where possible. You only propose: a person reads the split and decides whether anything starts.',
    '',
    'Read the code you need to plan well. Do not change files, do not create branches, tasks, issues or pull requests, and do not start other agents.',
    '',
    quotedData('work_stream_goal', input.goal),
    '',
    'Agents you may assign (use the slug):',
    ...scope.agents.map((a) => `- ${a.slug}: ${promptLine(a.name)}${a.role ? `, ${promptLine(a.role)}` : ''}`),
    '',
    scope.repos.length ? 'Repositories (use the slug; every task works in exactly one):' : 'The project has no repository: set "repository" to null.',
    ...scope.repos.map((r) => `- ${r.slug}: ${promptLine(r.name)}${r.primary ? ' (primary)' : ''}`),
    ...(open.length ? ['', 'The current plan, which you should change:', quotedData('work_stream_plan', wire(open))] : []),
    ...(locked.length ? ['', 'These tasks already started or are done. Do not repeat or change them; others may depend on their keys:', quotedData('work_stream_started', wire(locked))] : []),
    ...(input.instruction ? ['', 'What the person wants to change:', quotedData('work_stream_change', input.instruction)] : []),
    '',
    'Rules:',
    `- At most ${WORK_STREAM_LIMITS.tasks} tasks in total. Prefer few tasks that each end in one small pull request.`,
    '- "dependsOn" lists the keys of tasks whose pull requests must be merged first. A dependent task starts from the default branch after that. No cycles.',
    '- Two tasks that change the same files should depend on each other.',
    `- Every task has 1 to ${WORK_STREAM_LIMITS.criteria} acceptance criteria that can be checked. The description must be enough for an agent that has not read this conversation.`,
    '- "key" is short: lower-case letters, digits and hyphens, at most 32 characters.',
    '',
    'End your answer with one JSON block in exactly this form, without triple backticks inside it:',
    '```json',
    '{"tasks":[{"key":"api","title":"…","description":"…","acceptanceCriteria":["…"],"dependsOn":[],"agent":"agent-slug","repository":"repository-slug"}]}',
    '```',
  ].join('\n');
}

export function taskPrompt(input: { task: WorkStreamPlanTask; repo: ProjectRepo | null; branch: string; done: readonly { title: string; url: string | null }[] }): string {
  const { task, repo, branch, done } = input;
  const head = [
    'Carry out this one task. It is part of a work stream whose split a person approved; other tasks are done by other agents, so stay inside this one.',
    '',
    quotedData('work_stream_task', taskText(task)),
    ...(done.length ? ['', 'Earlier tasks it builds on, already finished:', quotedData('work_stream_finished', done.map((d) => `- ${d.title}${d.url ? ` (${d.url})` : ''}`).join('\n'))] : []),
  ];
  if (!repo) return [...head, '', 'The project has no repository. Give the result in your answer.'].join('\n');
  const base = repo.defaultBranch ? promptLine(repo.defaultBranch) : null;
  const from = base ? `origin/${base}` : 'the default branch of origin (git symbolic-ref refs/remotes/origin/HEAD)';
  return [
    ...head,
    '',
    'How to work:',
    `1. If the working directory has changes that are not yours, stop and say so. Otherwise run git fetch origin and create the branch ${branch} from ${from}. Do not start from the branch that happens to be checked out. If origin already has ${branch}, it is an earlier try of this task: continue on it.`,
    '2. Make the change and run the checks of the repository that it can break.',
    `3. Commit and push: git push origin HEAD:${branch}`,
    repo.githubRepo
      ? `4. Open one pull request from ${branch} to ${base ?? 'the default branch'} in ${promptLine(repo.githubRepo)}, or update the one that is open. Say in it how each acceptance criterion is met.`
      : '4. Say in your answer how each acceptance criterion is met. A person takes the branch from there.',
    '',
    'Rules:',
    `- Push only to ${branch}. Never push to the default branch, never force-push, never merge a pull request.`,
    '- Never delete, skip or weaken a test, a check or a lint rule to make it pass.',
    '- Do not start other tasks of the work stream.',
    ...(repo.githubRepo ? ['', 'End your answer with one JSON block:', '```json', '{"prUrl":"https://github.com/owner/repository/pull/1"}', '```'] : []),
  ].join('\n');
}
