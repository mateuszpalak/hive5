import type { Id, IsoDate } from './primitives.ts';

export type NotificationKind = 'mention' | 'dm' | 'approval' | 'task' | 'workflow' | 'agent' | 'system' | 'thread' | 'reminder';

export interface HiveNotification {
  id: Id;
  kind: NotificationKind;
  title: string;
  body: string;
  link?: string;
  createdAt: IsoDate;
  activeElsewhere?: boolean;
  activeClientIds?: string[];
}
