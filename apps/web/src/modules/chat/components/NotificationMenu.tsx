import { useQueryClient } from '@tanstack/react-query';
import { AtSign, Bell, BellOff, BellRing, Check } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVELS, defaultNotificationLevel, type ChannelNotificationLevel } from '@hive/contracts';
import { lazyRecord, useSession } from '@/shell';
import { Button, Menu, toast, type MenuItem } from '@/ui';
import { chatApi } from '../api';
import { patchChannel } from '../cache';
import { isDirect } from '../format';
import type { ChannelSummary } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/** PLAN §15.1 p.6: what notifies me in this conversation (quiet by default). */

export const LEVEL_LABELS = lazyRecord(CHANNEL_NOTIFICATION_LEVELS, (l) => tr(`level.${l}`));
export const LEVEL_HINTS = lazyRecord(CHANNEL_NOTIFICATION_LEVELS, (l) => tr(`levelHint.${l}`));

export function levelIcon(level: ChannelNotificationLevel, className = 'size-4') {
  if (level === 'all') return <BellRing className={className} />;
  if (level === 'none') return <BellOff className={className} />;
  return <Bell className={className} />;
}

export function effectiveLevel(channel: Pick<ChannelSummary, 'notificationLevel' | 'kind'>): ChannelNotificationLevel {
  return channel.notificationLevel ?? defaultNotificationLevel(channel.kind);
}

/**
 * Choosing a level. The kind's default level means "follow the default" in every place that sets it
 * (header bell, channel and DM options, Settings → Notifications; PLQ-603, i1 of PLQ-596): the
 * explicit choice is cleared instead of being saved, so the option labelled "(default)" really is
 * the default. Any other level is saved as an explicit choice.
 */
export function chosenLevel(kind: ChannelSummary['kind'], level: ChannelNotificationLevel | null): ChannelNotificationLevel | null {
  return level === null || level === defaultNotificationLevel(kind) ? null : level;
}

export function useSetNotificationLevel(channel: ChannelSummary) {
  const qc = useQueryClient();
  const { org } = useSession();
  return (choice: ChannelNotificationLevel | null) => {
    const level = chosenLevel(channel.kind, choice);
    const before = { notificationLevel: channel.notificationLevel, notificationLevelExplicit: channel.notificationLevelExplicit };
    patchChannel(qc, org.id, channel.id, (c) => ({ ...c, notificationLevel: level ?? defaultNotificationLevel(c.kind), notificationLevelExplicit: level !== null }));
    void chatApi
      .setNotificationLevel(channel.id, level)
      .then((c) => patchChannel(qc, org.id, channel.id, (x) => ({ ...x, notificationLevel: c.notificationLevel, notificationLevelExplicit: c.notificationLevelExplicit })))
      .catch((err: Error) => {
        patchChannel(qc, org.id, channel.id, (x) => ({ ...x, ...before }));
        toast.error(tr('notify.failed'), { description: err.message });
      });
  };
}

export function NotificationMenu({ channel }: { channel: ChannelSummary }) {
  const set = useSetNotificationLevel(channel);
  const current = effectiveLevel(channel);
  const def = defaultNotificationLevel(channel.kind);
  const items: MenuItem[] = [
    { type: 'label', label: isDirect(channel) ? tr('notify.dm') : tr('notify.channel') },
    ...CHANNEL_NOTIFICATION_LEVELS.map((level): MenuItem => ({
      label: (
        <span className="flex flex-col">
          <span>
            {LEVEL_LABELS[level]}
            {level === def && <span className="text-subtle">{tr('notify.default')}</span>}
          </span>
          <span className="text-xs text-subtle">{LEVEL_HINTS[level]}</span>
        </span>
      ),
      icon: level === current ? <Check /> : level === 'mentions' ? <AtSign /> : levelIcon(level),
      onSelect: () => set(level),
    })),
  ];
  return (
    <Menu
      align="end"
      items={items}
      trigger={(p) => (
        <Button
          {...p}
          variant="ghost"
          size="icon"
          className="text-muted"
          aria-label={tr('notify.current', { level: LEVEL_LABELS[current] })}
          title={tr('notify.current', { level: LEVEL_LABELS[current] })}
        >
          {levelIcon(current)}
        </Button>
      )}
    />
  );
}
