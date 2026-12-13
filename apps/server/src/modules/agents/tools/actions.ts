import { z } from 'zod';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import { proposedActionSchema } from '@hive/contracts';
import { fail, ok, type HiveToolsContext, type ToolDomain } from './shared.ts';

function proposeActionTool(propose: NonNullable<HiveToolsContext['proposeAction']>): ToolDefinition {
  return defineTool({
    name: 'propose_action',
    description:
      'Propose one concrete step that the person you work for can run with one click: install a Marketplace item (agent, skill, guideline, workflow or automation), create a task in a project, or create a public channel. A card with "Do it" and "Dismiss" goes to this conversation; nothing happens until that person clicks "Do it", and it then runs with their own permissions. You never run it yourself. Use it instead of telling the person where to click when one of these steps is what they need; propose one step at a time. After the call, end the turn without repeating the card.',
    readOnly: true,
    inputSchema: z.object({
      action: proposedActionSchema,
      reason: z.string().trim().min(1).max(500).describe('one sentence on why this step helps; shown on the card'),
    }),
    handler: async (input) => {
      const result = await propose({ action: input.action, reason: input.reason });
      if ('error' in result) return fail(result.error);
      return ok({ proposalId: result.proposal.id, status: 'pending', note: 'The card is in the conversation. End the turn now; the person decides.' });
    },
  });
}

export const actionTools: ToolDomain = {
  tools: ({ c }) => (c.proposeAction ? [proposeActionTool(c.proposeAction)] : []),
};
