import { z } from 'zod';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { fail, ok, unavailable, type ToolDomain, type ToolScope } from './shared.ts';

function requestApproval(s: ToolScope): ToolDefinition {
  const { c } = s;
  return defineTool({
    name: 'request_approval',
    description: 'Ask a person (the person you act for) for approval, a decision or information and wait for the answer. Use it before risky steps or when you need a decision.',
    readOnly: true,
    inputSchema: z.object({
      title: z.string().min(1).max(300).describe('a short question / what should be approved'),
      detail: z.string().max(20_000).default('').describe('details, plan, criteria (markdown)'),
    }),
    handler: async (input) => {
      const outcome = await c.requestApproval({ title: input.title, detail: input.detail });
      if (outcome.status === 'cancelled') return fail('The approval request was cancelled.');
      return ok({ decision: outcome.approved ? 'approved' : 'rejected', comment: outcome.comment ?? '' });
    },
  });
}

function proposeInstructionsChange(s: ToolScope): ToolDefinition {
  const { c } = s;
  return defineTool({
    name: 'propose_instructions_change',
    description:
      'Propose a change to your own instructions (e.g. after a correction from a person or when you see a missing rule). Give the FULL new text of the instructions and a short rationale. Nothing changes right away: the agent owner sees the differences and accepts, edits or rejects the proposal. A new proposal replaces an earlier one that is not decided yet.',
    readOnly: true,
    inputSchema: z.object({
      instructions: z.string().min(1).max(50_000).describe('the full new text of the instructions (markdown); keep what should stay unchanged'),
      rationale: z.string().min(1).max(4000).describe('why this change: what went wrong or what is missing (1-3 sentences)'),
    }),
    handler: async (input) => {
      const agents = c.services.optional('agents');
      if (!agents?.proposeInstructionsChange) return unavailable('agents');
      try {
        const r = await agents.proposeInstructionsChange({ agentId: c.agent.id, runId: c.runId, actingUserId: c.actingUserId, instructions: input.instructions, rationale: input.rationale });
        return ok({
          proposalId: r.proposalId,
          status: 'pending',
          note: `The proposal is waiting for the decision of ${r.ownerName ? `the owner (${r.ownerName})` : 'the agent owner'}. Until then the current instructions apply.`,
        });
      } catch (err) {
        return fail(err instanceof Error ? err.message : String(err));
      }
    },
  });
}

export const approvalTools: ToolDomain = {
  tools: (s) => [requestApproval(s), proposeInstructionsChange(s)],
};
