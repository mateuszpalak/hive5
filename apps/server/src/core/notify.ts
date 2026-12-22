import { randomUUID } from 'node:crypto';
import { renderLocalizable, type HiveNotification, type Id, type Localizable, type ServerLocale } from '@hive/contracts';
import type { EventBus } from './bus.ts';
import type { Identity } from './identity.ts';

export type NotificationText = Localizable | ((locale: ServerLocale) => string);
export type NotificationHints = Pick<HiveNotification, 'activeElsewhere' | 'activeClientIds'>;

export interface NotificationInput extends Pick<HiveNotification, 'kind' | 'link'> {
  title: NotificationText;
  body: NotificationText;
  id?: Id;
  createdAt?: string;
  onlyMembersOf?: Id;
  hintsFor?: (userId: Id) => NotificationHints;
}

export interface NotifyContext {
  bus: Pick<EventBus, 'emit'>;
  identity: Pick<Identity, 'localeOf'>;
}

const renderText = (locale: ServerLocale, text: NotificationText): string => (typeof text === 'function' ? text(locale) : renderLocalizable(locale, text));

export async function notifyUsers(ctx: NotifyContext, userIds: Iterable<Id>, n: NotificationInput): Promise<void> {
  for (const userId of new Set(userIds)) {
    const locale = await ctx.identity.localeOf(userId);
    const notification: HiveNotification = {
      id: n.id ?? randomUUID(),
      kind: n.kind,
      title: renderText(locale, n.title),
      body: renderText(locale, n.body),
      ...(n.link === undefined ? {} : { link: n.link }),
      createdAt: n.createdAt ?? new Date().toISOString(),
      ...n.hintsFor?.(userId),
    };
    await ctx.bus.emit('notification', { notification }, { audience: { users: [userId], ...(n.onlyMembersOf === undefined ? {} : { org: n.onlyMembersOf }) } });
  }
}
