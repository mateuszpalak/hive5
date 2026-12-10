import type { ModuleContext } from '../../../sdk.ts';
import type { ChatActions } from '../actions.ts';
import type { AgentRunner } from '../agent-runner.ts';
import type { ChatChoices } from '../choices.ts';
import type { Chat } from '../service.ts';
import { registerChannelRoutes } from './channels.ts';
import { createChatRoutes } from './context.ts';
import { registerConversationRoutes } from './conversations.ts';
import { registerDirectoryRoutes } from './directory.ts';
import { registerMemberRoutes } from './members.ts';
import { registerMessageActionRoutes } from './message-actions.ts';
import { registerMessageRoutes } from './messages.ts';

export function registerRoutes(ctx: ModuleContext, chat: Chat, runner: AgentRunner, actions: ChatActions, choices: ChatChoices): void {
  const rt = createChatRoutes(ctx, chat, runner, actions, choices);
  registerDirectoryRoutes(rt);
  registerChannelRoutes(rt);
  registerMemberRoutes(rt);
  registerConversationRoutes(rt);
  registerMessageRoutes(rt);
  registerMessageActionRoutes(rt);
}
