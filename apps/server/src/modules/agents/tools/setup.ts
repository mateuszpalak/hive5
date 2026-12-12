import { z } from 'zod';
import { defineTool, type ToolDefinition } from '@hive/plugin-sdk';
import type { OrgSetupStep } from '@hive/contracts';
import { ok, type HiveToolsContext, type ToolDomain } from './shared.ts';

const STEP_HINTS: Readonly<Record<OrgSetupStep, string>> = {
  project: 'No project yet: create one from the project switcher at the top of the sidebar.',
  device: 'No device yet: install the Hive5 desktop app and choose "Use this computer", or add a server in Settings → Connections → Devices.',
  device_online: 'No device is online: open the Hive5 desktop app on one of the devices.',
  ai_provider: 'No AI provider is installed: an admin installs Claude in the Marketplace.',
  ai_account: 'The AI account is not connected: Settings → Your account → AI accounts.',
  agents: 'The team has no agents besides the Guide: Agents → New agent, or a ready team.',
  team: 'Nobody else is in the organization yet: an admin invites people in Settings → Team → Members.',
};

function getSetupStatus(setupStatus: NonNullable<HiveToolsContext['setupStatus']>): ToolDefinition {
  return defineTool({
    name: 'get_setup_status',
    description:
      'See how far Hive5 is set up for the person you work for: their devices and which are online, their AI account connection and 5-hour limit use, what is installed in the organization (and what has an update), modules that are off, projects, how many people and which agents there are, and the setup steps still missing with where to do each. Read only; it changes nothing. The result is about that person: in a channel, share device names or account details only when they asked.',
    readOnly: true,
    inputSchema: z.object({}),
    handler: async () => {
      const status = await setupStatus();
      return ok({ ...status, nextSteps: status.missing.map((step) => ({ step, hint: STEP_HINTS[step] })) });
    },
  });
}

export const setupTools: ToolDomain = {
  tools: ({ c }) => (c.setupStatus ? [getSetupStatus(c.setupStatus)] : []),
};
