import type { Id, WorkflowsService } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import type { RunRow } from './types.ts';

export interface StepExecutor {
  executorUserId: Id;
  runnerTarget?: string;
  maxTurns?: number;
}

export async function setStepExecutor(db: Queryable, input: Parameters<WorkflowsService['handoffStep']>[0]): Promise<void> {
  const executor: StepExecutor = {
    executorUserId: input.executorUserId,
    ...(input.runnerTarget ? { runnerTarget: input.runnerTarget } : {}),
    ...(input.maxTurns ? { maxTurns: input.maxTurns } : {}),
  };
  await db`UPDATE workflow_runs SET step_executors = step_executors || ${db.json({ [input.nodeId]: { ...executor } })} WHERE id = ${input.runId}`;
}

export function stepPayers(run: Pick<RunRow, 'stepExecutors'>): Record<string, Id> {
  return Object.fromEntries(
    Object.keys(run.stepExecutors).flatMap((nodeId) => {
      const executor = stepExecutor(run, nodeId);
      return executor ? [[nodeId, executor.executorUserId]] : [];
    }),
  );
}

export function stepExecutor(run: Pick<RunRow, 'stepExecutors'>, nodeId: string): StepExecutor | null {
  const e = run.stepExecutors[nodeId];
  if (!e || typeof e !== 'object') return null;
  const x = e as Record<string, unknown>;
  if (typeof x['executorUserId'] !== 'string') return null;
  return {
    executorUserId: x['executorUserId'],
    ...(typeof x['runnerTarget'] === 'string' ? { runnerTarget: x['runnerTarget'] } : {}),
    ...(typeof x['maxTurns'] === 'number' ? { maxTurns: x['maxTurns'] } : {}),
  };
}
