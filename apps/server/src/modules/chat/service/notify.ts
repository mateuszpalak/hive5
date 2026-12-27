import { messageChoices, shouldNotify, type HiveNotification, type Id, type Mention, type Message } from '@hive/contracts';
import { renderServerMessage, serverLocaleOf, sm } from '../../../sdk.ts';
import { previewText } from '../mentions.ts';
import { realUserMentions } from '../notifications.ts';
import type { ChannelRow, ChatNotificationHints } from '../types.ts';
import type { ChatDeps } from './access.ts';
import { bindDeps, messageLink, waitingAddressee } from './core.ts';

async function notify(d: ChatDeps, channel: ChannelRow, message: Message, mentions: Mention[], opts: { dms?: boolean; onlyMentions?: boolean } = {}): Promise<void> {
  const authorId = message.author.kind === 'user' ? message.author.id : null;
  const mentioned = new Set(realUserMentions(mentions));
  const onlyMentions = opts.onlyMentions === true || opts.dms === false;
  const direct = channel.kind === 'dm' || channel.kind === 'group_dm';
  const isThreadReply = message.threadId !== null && message.alsoSentToChannel !== true;

  const members = await d.self.getCurrentChannelUserIds(channel.id);
  const memberSet = new Set(members);
  const candidates = new Set<Id>(mentioned);
  if (!onlyMentions) for (const uid of members) candidates.add(uid);
  const waitingFor = onlyMentions ? null : waitingAddressee(message);
  if (waitingFor) candidates.add(waitingFor);
  candidates.delete(authorId ?? '');
  if (!candidates.size) return;

  const [levels, threadStates] = await Promise.all([d.self.prefs.levels(channel.id), message.threadId ? d.self.prefs.threadStates(message.threadId) : Promise.resolve(new Map<Id, never>())]);
  let name: string | null = null;
  const link = messageLink(message);
  const body = previewText(message.body);

  for (const uid of candidates) {
    const isMention = mentioned.has(uid);
    if (channel.kind !== 'public' && !memberSet.has(uid)) continue;
    if (uid === waitingFor) {
      const settings = await d.ctx.identity.getSettings(uid);
      if (settings.notifications?.approvals === false) continue;
      name ??= (await d.self.nameResolver(channel.orgId, [message.author]))(message.author);
      const notification: HiveNotification & ChatNotificationHints = {
        id: crypto.randomUUID(),
        kind: 'approval',
        title: renderServerMessage(serverLocaleOf(settings), direct ? sm('notify.waitingDecision', { name }) : sm('notify.waitingDecisionIn', { name, channel: channel.name })),
        body: previewText(messageChoices(message.metadata)?.question ?? message.body),
        link,
        createdAt: message.createdAt,
        ...d.self.activity.hints(uid),
      };
      await d.ctx.bus.emit('notification', { notification }, { audience: { users: [uid], org: channel.orgId } });
      await d.ctx.bus.emit('inbox.changed', { userId: uid }, { audience: { users: [uid], org: channel.orgId } });
      continue;
    }
    const level = levels.get(uid);
    const threadState = message.threadId ? threadStates.get(uid) : undefined;
    const base = { channelKind: channel.kind, mentioned: isMention, isAuthor: uid === authorId, ...(level ? { level } : {}), ...(threadState ? { threadState } : {}) };
    const asThread = message.threadId !== null && shouldNotify({ ...base, isThreadReply: true });
    const asMessage = isThreadReply ? asThread : shouldNotify({ ...base, isThreadReply: false }) || asThread;
    if (!asMessage) continue;
    const kind: HiveNotification['kind'] = isMention ? 'mention' : isThreadReply || (asThread && threadState === 'following') ? 'thread' : direct ? 'dm' : 'system';
    const quiet = kind === 'dm' && message.author.kind === 'agent' && d.ctx.presence.status(uid) === 'online';
    const settings = await d.ctx.identity.getSettings(uid);
    if (kind === 'mention' && settings.notifications?.mentions === false) continue;
    if (kind === 'dm' && settings.notifications?.dms === false) continue;
    name ??= (await d.self.nameResolver(channel.orgId, [message.author]))(message.author);
    const title = renderServerMessage(
      serverLocaleOf(settings),
      kind === 'mention'
        ? direct
          ? sm('notify.mentionedInDm', { name })
          : sm('notify.mentionedIn', { name, channel: channel.name })
        : kind === 'dm'
          ? sm('notify.wroteToYou', { name })
          : kind === 'thread'
            ? direct
              ? sm('notify.repliedInThreadDm', { name })
              : sm('notify.repliedInThread', { name, channel: channel.name })
            : sm('notify.wroteIn', { name, channel: channel.name }),
    );
    const notification: HiveNotification & ChatNotificationHints = {
      id: crypto.randomUUID(),
      kind,
      title,
      body,
      link,
      createdAt: message.createdAt,
      ...d.self.activity.hints(uid),
    };
    await d.ctx.bus.emit(quiet ? 'notification.quiet' : 'notification', { notification }, { audience: { users: [uid], org: channel.orgId } });
  }
}

export function createNotify(d: ChatDeps) {
  return bindDeps(d, { notify });
}

export type ChatNotify = ReturnType<typeof createNotify>;
