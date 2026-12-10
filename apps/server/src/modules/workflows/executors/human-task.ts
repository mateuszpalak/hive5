import type { JsonObject } from '@hive/contracts';
import { renderServerMessage, sm } from '../../../sdk.ts';
import type { StepOutcome } from '../types.ts';
import { asActor, createTaskOnce } from './actors.ts';
import type { Executor } from './context.ts';
import { s } from './util.ts';

export const humanTaskExecutor: Executor = async (ec): Promise<StepOutcome> => {
  const title = s(ec.input['title']) || ec.node.label || 'Task from a workflow';
  const instruction = s(ec.input['instruction']);
  const rawAssignee = ec.node.config['assignee'];
  const admins = rawAssignee === 'project_admins' || rawAssignee === 'org_admins' ? (await ec.ctx.identity.listMembers(ec.run.orgId)).filter((m) => m.role !== 'member').map((m) => m.userId) : [];
  const assignee = asActor(rawAssignee, ec.run, ec.scope, admins) ?? asActor(ec.input['assignee'], ec.run, ec.scope);
  const tasks = ec.ctx.services.optional('tasks');
  const projectId = s(ec.input['projectId']) || ec.run.projectId;
  if (!tasks || !projectId) {
    ec.log(!tasks ? 'The tasks module is unavailable; mark the step as done by hand.' : 'The run has no project; mark the step as done by hand.');
    return { status: 'blocked', output: { title, instruction } };
  }
  const link = `${ec.ctx.config.baseUrl.replace(/\/$/, '')}/workflows/runs/${ec.run.id}`;
  const { task } = await createTaskOnce(
    tasks,
    {
      orgId: ec.run.orgId,
      projectId,
      title,
      description: [instruction, `---\nTask created by the workflow "${ec.workflowName}" ([run](${link})).`].filter(Boolean).join('\n\n'),
      assignee,
      labels: ['workflow'],
      links: [{ kind: 'workflow_run', runId: ec.run.id }],
      context: { workflowRunId: ec.run.id, workflowNodeId: ec.node.id },
    },
    `workflow:${ec.idempotencyKey}`,
    { kind: 'system' },
  );
  const assigneeMeta: JsonObject = assignee?.kind === 'user' ? { assigneeId: assignee.id } : {};
  await ec.setMeta({ taskId: task.id, ...assigneeMeta });
  ec.log(`Created the task #${task.number}: ${task.title}`);
  if (assignee?.kind === 'user') {
    const locale = await ec.ctx.identity.localeOf(assignee.id);
    await ec.ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          kind: 'task',
          title: renderServerMessage(locale, sm('notify.workflowNewTask', { title })),
          body: ec.workflowName,
          link: `/workflows/runs/${ec.run.id}`,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [assignee.id] } },
    );
  }
  return { status: 'blocked', output: { taskId: task.id, taskNumber: task.number, title }, meta: { taskId: task.id, ...assigneeMeta } };
};
