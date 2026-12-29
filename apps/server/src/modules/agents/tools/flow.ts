import { z } from 'zod';
import { describedFlowsSchema } from '@hive/contracts';
import { defineTool } from '@hive/plugin-sdk';
import { fail, failWith, ok, type ToolDomain } from './shared.ts';

export const DESCRIBE_FLOW = 'describe_flow';

export const flowTools: ToolDomain = {
  tools: ({ c, defaultProjectId }) => {
    const { recordFlow } = c;
    if (!recordFlow || !defaultProjectId) return [];
    return [
      defineTool({
        name: DESCRIBE_FLOW,
        description:
          'Show the person who reviews your result how the application works after your change: the steps in order, and which of them are new, changed or removed. Call it once, at the end, when your change alters what the application does. Leave it out for a change nobody can notice (formatting, renames, tests only). Write short titles in the language of the request, without names from the code. Review shows it as your description, with links to the code. Calling it again replaces it.',
        readOnly: true,
        inputSchema: z.object({ flows: describedFlowsSchema.describe('usually one; more only when the change touches separate flows') }),
        handler: async ({ flows }) => {
          const steps = flows.flatMap((f) => f.stages.flat());
          if (steps.every((s) => s.state === 'same')) return fail('No step is new, changed or removed, so there is nothing to show.');
          const unlinked = steps.filter((s) => s.state !== 'same' && s.links.length === 0);
          if (unlinked.length) return fail(`Give the changed code behind these steps in "links": ${unlinked.map((s) => `"${s.title}"`).join(', ')}.`);
          try {
            await recordFlow(flows);
          } catch (err) {
            return failWith(c, DESCRIBE_FLOW, err);
          }
          return ok({ recorded: true, note: 'Shown in Review as your description. Links to files that are not part of the change are left out there.' });
        },
      }),
    ];
  },
};
