import { useMemo } from 'react';
import { Hash, Lock } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVEL_LABELS, CHANNEL_NOTIFICATION_LEVELS, defaultNotificationLevel, type ChannelNotificationLevel } from '@hive/contracts';
import { Card, CardHeader, Select, Spinner } from '@/ui';
import { isDirect } from '../format';
import { useChannels } from '../hooks';
import type { ChannelSummary } from '../types';
import { effectiveLevel, LEVEL_HINTS, useSetNotificationLevel } from './NotificationMenu';

const DEFAULT_VALUE = 'default';

function ChannelRow({ channel }: { channel: ChannelSummary }) {
  const set = useSetNotificationLevel(channel);
  const def = defaultNotificationLevel(channel.kind);
  const value = channel.notificationLevelExplicit ? effectiveLevel(channel) : DEFAULT_VALUE;
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        {channel.kind === 'private' ? <Lock className="size-3.5 shrink-0 text-muted" /> : <Hash className="size-3.5 shrink-0 text-muted" />}
        <span className="truncate">{channel.name}</span>
      </span>
      <Select
        aria-label={`Powiadomienia z kanału ${channel.name}`}
        controlSize="sm"
        className="w-auto shrink-0 pr-8 text-xs"
        value={value}
        onChange={(e) => set(e.target.value === DEFAULT_VALUE ? null : (e.target.value as ChannelNotificationLevel))}
      >
        <option value={DEFAULT_VALUE}>Domyślnie ({CHANNEL_NOTIFICATION_LEVEL_LABELS[def].toLowerCase()})</option>
        {CHANNEL_NOTIFICATION_LEVELS.map((level) => (
          <option key={level} value={level}>
            {CHANNEL_NOTIFICATION_LEVEL_LABELS[level]}
          </option>
        ))}
      </Select>
    </li>
  );
}

/**
 * Ustawienia → Powiadomienia (slot `notifications`, PLAN §15.1 p.6): notification level of every
 * channel I am a member of. Channels with a changed level come first. Threads are followed or
 * muted from the thread panel.
 */
export function NotificationSettingsCard() {
  const { data, isLoading } = useChannels();
  const channels = useMemo(
    () =>
      (data ?? [])
        .filter((c) => c.isMember && !isDirect(c) && !c.archivedAt)
        .sort((a, b) => Number(Boolean(b.notificationLevelExplicit)) - Number(Boolean(a.notificationLevelExplicit)) || a.name.localeCompare(b.name, 'pl')),
    [data],
  );
  return (
    <Card>
      <CardHeader
        title="Kanały"
        description={`Domyślnie kanały powiadamiają tylko o wzmiankach i obserwowanych wątkach, a rozmowy prywatne o każdej wiadomości. „${CHANNEL_NOTIFICATION_LEVEL_LABELS.all}”: ${LEVEL_HINTS.all.toLowerCase()}. Wątki obserwujesz lub wyciszasz w panelu wątku.`}
      />
      {isLoading ? (
        <Spinner className="mx-auto my-6 size-5" />
      ) : channels.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted">Nie należysz jeszcze do żadnego kanału.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-border overflow-y-auto scrollbar-thin">
          {channels.map((c) => (
            <ChannelRow key={c.id} channel={c} />
          ))}
        </ul>
      )}
    </Card>
  );
}
