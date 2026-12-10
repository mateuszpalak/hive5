import { z } from 'zod';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { fail, ok, unavailable, type ToolDomain, type ToolScope } from './shared.ts';

function workflowGateDecide(s: ToolScope): ToolDefinition {
  const { c, caps } = s;
  return defineTool({
    name: 'workflow_gate_decide',
    description:
      'Record your opinion (approve / reject) on a workflow approval gate. It is only an opinion recorded on behalf of your owner: it is not a vote and NEVER replaces the required human approval; the gate still waits for people.',
    inputSchema: z.object({
      runId: z.string().uuid().optional().describe('workflow run (by default the one you work in)'),
      nodeId: z.string().min(1).max(200).describe('id of the gate node (approval)'),
      decision: z.enum(['approve', 'reject']),
      comment: z.string().max(4000).optional().describe('rationale (markdown)'),
    }),
    handler: async (input) => {
      const workflows = c.services.optional('workflows');
      if (!workflows?.decideGateAsAgent) return unavailable('workflows');
      const fromContext = c.context['workflowRunId'];
      const ownRun = typeof fromContext === 'string' ? fromContext : undefined;
      const runId = input.runId ?? ownRun;
      if (!runId) return fail('No workflow run; give runId.');
      if (runId !== ownRun && !caps.ownerAuthority) return fail('You can record an opinion only on a gate of the workflow run you work in.');
      const run = await workflows.getRun(runId).catch(() => null);
      if (!run || run.orgId !== c.orgId) return fail('Workflow run not found.');
      try {
        await workflows.decideGateAsAgent({
          runId,
          nodeId: input.nodeId,
          agentId: c.agent.id,
          decision: input.decision,
          onBehalfOfOwner: caps.ownerAuthority,
          ...(input.comment ? { comment: input.comment } : {}),
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
      return ok({ recorded: true, counted: false, note: 'Agent opinion recorded; it does not count as human approval.' });
    },
  });
}

export const workflowTools: ToolDomain = {
  module: 'workflows',
  tools: (s) => [workflowGateDecide(s)],
};
