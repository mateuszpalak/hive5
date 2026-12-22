import type { ModuleContext } from '../../sdk.ts';
import { ChatAttachments } from './attachments.ts';
import { ChatConversations } from './conversations.ts';
import { ChatDecisions } from './decisions.ts';
import { ActivityTracker, ChatNotificationPrefs } from './notifications.ts';
import { ChatReminders } from './reminders.ts';
import { ChannelAudienceCache } from './service/audience-cache.ts';
import { createAccess, type ChatAccess } from './service/access.ts';
import { createChannels, type ChatChannels } from './service/channels.ts';
import type { ChatCore } from './service/core.ts';
import { createMembers, type ChatMembers } from './service/members.ts';
import { createMessages, type ChatMessages } from './service/messages.ts';
import { createNotify, type ChatNotify } from './service/notify.ts';
import { createSearch, type ChatSearch } from './service/search.ts';

export { DEFAULT_CHANNEL_NAME, MAX_BODY, dmKey, isUuid, messageLink, normalizeChannelName, systemI18n, toChannel, toMessage, waitingAddressee, type Access, type ChatMessage } from './service/core.ts';
export { prefixTsQuery } from './service/search.ts';

export type Chat = ChatCore & ChatAccess & ChatChannels & ChatMembers & ChatNotify & ChatMessages & ChatSearch;

export function createChat(ctx: ModuleContext): Chat {
  const chat: Chat = {
    now: () => new Date(),
    activity: new ActivityTracker(),
    audienceCache: new ChannelAudienceCache((channelId) => chat.getCurrentChannelUserIds(channelId)),
    get db() {
      return ctx.db;
    },
  } as Chat;
  const d = { ctx, self: chat };
  Object.assign(chat, createAccess(ctx, chat), createChannels(d), createMembers(d), createNotify(d), createMessages(d), createSearch(d));
  Object.assign(chat, {
    attachments: new ChatAttachments(ctx, chat),
    prefs: new ChatNotificationPrefs(ctx),
    reminders: new ChatReminders(ctx, chat),
    conversations: new ChatConversations(ctx, chat),
    decisions: new ChatDecisions(ctx, chat),
  });
  return chat;
}
