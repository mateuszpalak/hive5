import { defineMessages } from '@/shell';
import type { AutomationActionDef } from './types';

type RunAgentAction = Extract<AutomationActionDef, { kind: 'run_agent' }>;

export const OWNER_DM = 'owner-dm';

export const replyTargetMessages = defineMessages(
  'automations.replyTarget',
  { option: 'My DM with the agent', describe: 'my DM with the agent' },
  { option: 'Mój DM z agentem', describe: 'mój DM z agentem' },
);

export function withAgent(action: RunAgentAction, agentId: string): AutomationActionDef {
  const { agentSlug, ...rest } = action;
  return agentId ? { ...rest, agentId } : { ...rest, agentId, ...(agentSlug ? { agentSlug } : {}) };
}

export function withReplyTarget(action: RunAgentAction, target: string): AutomationActionDef {
  const { replyToOwnerDm: _dm, postToChannelId: _channel, ...rest } = action;
  return target === OWNER_DM ? { ...rest, replyToOwnerDm: true } : { ...rest, postToChannelId: target };
}

export function replySuffix(action: RunAgentAction, channelName: ((id: string) => string | undefined) | undefined, channelWord: string): string {
  if (action.replyToOwnerDm) return ` → ${replyTargetMessages.t('describe')}`;
  return action.postToChannelId ? ` → #${channelName?.(action.postToChannelId) ?? channelWord}` : '';
}
