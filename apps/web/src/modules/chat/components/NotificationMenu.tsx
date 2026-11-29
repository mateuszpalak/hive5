import { useQueryClient } from '@tanstack/react-query';
import { AtSign, Bell, BellOff, BellRing, Check } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVEL_LABELS, CHANNEL_NOTIFICATION_LEVELS, defaultNotificationLevel, type ChannelNotificationLevel } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, Menu, toast, type MenuItem } from '@/ui';
import { chatApi } from '../api';
import { patchChannel } from '../cache';
import { isDirect } from '../format';
import type { ChannelSummary } from '../types';

/** PLAN §15.1 p.6 — what notifies me in this conversation (quiet by default). */

export const LEVEL_HINTS: Record<ChannelNotificationLevel, string> = {
  all: 'Każda nowa wiadomość',
  mentions: 'Wzmianki i obserwowane wątki',
  none: 'Nic, nawet wzmianki',
};

export function levelIcon(level: ChannelNotificationLevel, className = 'size-4') {
  if (level === 'all') return <BellRing className={className} />;
  if (level === 'none') return <BellOff className={className} />;
  return <Bell className={className} />;
}

export function effectiveLevel(channel: Pick<ChannelSummary, 'notificationLevel' | 'kind'>): ChannelNotificationLevel {
  return channel.notificationLevel ?? defaultNotificationLevel(channel.kind);
}

export function useSetNotificationLevel(channel: ChannelSummary) {
  const qc = useQueryClient();
  const { org } = useSession();
  return (level: ChannelNotificationLevel | null) => {
    const before = { notificationLevel: channel.notificationLevel, notificationLevelExplicit: channel.notificationLevelExplicit };
    patchChannel(qc, org.id, channel.id, (c) => ({ ...c, notificationLevel: level ?? defaultNotificationLevel(c.kind), notificationLevelExplicit: level !== null }));
    void chatApi
      .setNotificationLevel(channel.id, level)
      .then((c) => patchChannel(qc, org.id, channel.id, (x) => ({ ...x, notificationLevel: c.notificationLevel, notificationLevelExplicit: c.notificationLevelExplicit })))
      .catch((err: Error) => {
        patchChannel(qc, org.id, channel.id, (x) => ({ ...x, ...before }));
        toast.error('Nie udało się zmienić powiadomień', { description: err.message });
      });
  };
}

export function NotificationMenu({ channel }: { channel: ChannelSummary }) {
  const set = useSetNotificationLevel(channel);
  const current = effectiveLevel(channel);
  const def = defaultNotificationLevel(channel.kind);
  const items: MenuItem[] = [
    { type: 'label', label: isDirect(channel) ? 'Powiadomienia z tej rozmowy' : 'Powiadomienia z tego kanału' },
    ...CHANNEL_NOTIFICATION_LEVELS.map((level): MenuItem => ({
      label: (
        <span className="flex flex-col">
          <span>
            {CHANNEL_NOTIFICATION_LEVEL_LABELS[level]}
            {level === def && <span className="text-subtle"> (domyślnie)</span>}
          </span>
          <span className="text-xs text-subtle">{LEVEL_HINTS[level]}</span>
        </span>
      ),
      icon: level === current ? <Check /> : level === 'mentions' ? <AtSign /> : levelIcon(level),
      onSelect: () => set(level === def ? null : level),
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
          size="icon-sm"
          aria-label={`Powiadomienia: ${CHANNEL_NOTIFICATION_LEVEL_LABELS[current]}`}
          title={`Powiadomienia: ${CHANNEL_NOTIFICATION_LEVEL_LABELS[current]}`}
        >
          {levelIcon(current)}
        </Button>
      )}
    />
  );
}
