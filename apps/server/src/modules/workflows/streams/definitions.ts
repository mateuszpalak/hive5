import type { Id, WorkflowGraph } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { BuiltinWorkflow, DefinitionRow } from '../definition-row.ts';
import { normalizeGraph } from '../graph.ts';
import * as store from '../store.ts';

export const STREAM_AGENT_NODE = 'agent';

function singleAgentGraph(label: string): WorkflowGraph {
  return normalizeGraph({
    nodes: [
      { id: 'start', kind: 'start', label: 'Start', position: { x: 0, y: 0 }, config: {} },
      {
        id: STREAM_AGENT_NODE,
        kind: 'agent',
        label,
        position: { x: 260, y: 0 },
        config: { agentId: '{{context.workStream.agentId}}', instruction: '{{context.workStream.instruction}}', includeContext: false, reviewers: [] },
      },
      { id: 'end', kind: 'end', label: 'End', position: { x: 520, y: 0 }, config: {} },
    ],
    edges: [
      { id: 'start-agent', source: 'start', target: STREAM_AGENT_NODE },
      { id: 'agent-end', source: STREAM_AGENT_NODE, target: 'end' },
    ],
  });
}

const BUILTINS: Record<BuiltinWorkflow, { name: string; description: string; graph: WorkflowGraph }> = {
  stream_plan: { name: 'Work stream: plan', description: 'An agent proposes how to split the work into tasks', graph: singleAgentGraph('Plan the split') },
  stream_task: { name: 'Work stream: task', description: 'An agent carries out one approved task on its own branch', graph: singleAgentGraph('Carry out the task') },
};

export async function builtinWorkflowId(ctx: ModuleContext, orgId: Id, kind: BuiltinWorkflow): Promise<Id> {
  const { name, description, graph } = BUILTINS[kind];
  return ctx.db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`workflow-builtin:${orgId}:${kind}`}, 0))`;
    const [existing] = await tx<Pick<DefinitionRow, 'id'>[]>`SELECT id FROM workflows WHERE org_id = ${orgId} AND builtin = ${kind}`;
    if (existing) return (await store.updateDefinition(tx, existing.id, { graph, name, description, note: 'Updated with Hive5' }, null)).id;
    const created = await store.createDefinition(tx, { orgId, projectId: null, name, description, graph, source: 'custom', createdBy: null });
    await tx`UPDATE workflows SET builtin = ${kind} WHERE id = ${created.id}`;
    return created.id;
  });
}
