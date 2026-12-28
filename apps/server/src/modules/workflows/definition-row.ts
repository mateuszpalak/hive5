import type { Id, WorkflowDefinition, WorkflowLongFlowDefault } from '@hive/contracts';
import { workflowNeedsTask } from '@hive/contracts';
import { parseStoredSettings } from './long-flow.ts';

export type BuiltinWorkflow = 'stream_plan' | 'stream_task';

export interface DefinitionRow extends Omit<WorkflowDefinition, 'longFlow' | 'runWhere' | 'needsTask'> {
  runWhere: string | null;
  builtin: BuiltinWorkflow | null;
  sourceRef: string | null;
  archivedAt: string | null;
  longFlow: unknown;
  longFlowSetBy: Id | null;
  longFlowSetAt: string | null;
}

export type DefinitionView = WorkflowDefinition & { sourceRef: string | null; archivedAt: string | null; needsTask: boolean; builtin?: BuiltinWorkflow };

export function toDefinition(row: DefinitionRow): DefinitionView {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    version: row.version,
    graph: row.graph,
    source: row.source,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sourceRef: row.sourceRef,
    archivedAt: row.archivedAt,
    longFlow: longFlowDefaultOf(row),
    runWhere: row.runWhere ?? null,
    needsTask: workflowNeedsTask(row.graph),
    ...(row.builtin ? { builtin: row.builtin } : {}),
  };
}

function longFlowDefaultOf(row: DefinitionRow): WorkflowLongFlowDefault | null {
  const settings = parseStoredSettings(row.longFlow);
  if (!settings) return null;
  return { settings, setBy: row.longFlowSetBy, setAt: row.longFlowSetAt ? new Date(row.longFlowSetAt).toISOString() : new Date(0).toISOString() };
}
