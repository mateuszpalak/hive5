import type { Id, RemoteAgentTask } from '@hive/contracts';

const USAGE_CONTEXT_KEYS = ['source', 'agentId', 'runId'] as const;

export function taskFor(viewerId: Id, task: RemoteAgentTask): RemoteAgentTask {
  if (task.actingUserId === viewerId) return task;
  const context = Object.fromEntries(USAGE_CONTEXT_KEYS.flatMap((key) => (task.context[key] === undefined ? [] : [[key, task.context[key]]])));
  return { ...task, taskId: null, contextId: null, input: '', output: null, artifacts: [], error: null, context };
}
