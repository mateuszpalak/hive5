import { useMemo } from 'react';
import { Hash, Lock } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVELS, defaultNotificationLevel, type ChannelNotificationLevel } from '@hive/contracts';
import { compareText } from '@/shell';
import { Card, CardHeader, Select, Spinner } from '@/ui';
import { isDirect } from '../format';
import { useChannels } from '../hooks';
import type { ChannelSummary } from '../types';
import { effectiveLevel, LEVEL_HINTS, LEVEL_LABELS, useSetNotificationLevel } from './NotificationMenu';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/** a level other than the kind's default (an explicit choice equal to the default counts as the default) */
const changed = (c: ChannelSummary) => effectiveLevel(c) !== defaultNotificationLevel(c.kind);

function ChannelRow({ channel }: { channel: ChannelSummary }) {
  const set = useSetNotificationLevel(channel);
  const def = defaultNotificationLevel(channel.kind);
  // the same choices as the header bell and the conversation options: the default level is marked
  // "(default)" and choosing it follows the default (useSetNotificationLevel)
  return (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        {channel.kind === 'private' ? <Lock className="size-3.5 shrink-0 text-muted" /> : <Hash className="size-3.5 shrink-0 text-muted" />}
        <span className="truncate">{channel.name}</span>
      </span>
      <Select
        aria-label={tr('notify.channelSelect', { name: channel.name })}
        controlSize="sm"
        className="w-auto shrink-0 pr-8 text-xs"
        value={effectiveLevel(channel)}
        onChange={(e) => set(e.target.value as ChannelNotificationLevel)}
      >
        {CHANNEL_NOTIFICATION_LEVELS.map((level) => (
          <option key={level} value={level}>
            {LEVEL_LABELS[level]}
            {level === def ? tr('notify.default') : ''}
          </option>
        ))}
      </Select>
    </li>
  );
}

/**
 * Settings → Notifications (slot `notifications`, PLAN §15.1 p.6): notification level of every
 * channel I am a member of. Channels with a changed level come first. Threads are followed or
 * muted from the thread panel.
 */
export function NotificationSettingsCard() {
  const { data, isLoading } = useChannels();
  const channels = useMemo(
    () => (data ?? []).filter((c) => c.isMember && !isDirect(c) && !c.archivedAt).sort((a, b) => Number(changed(b)) - Number(changed(a)) || compareText(a.name, b.name)),
    [data],
  );
  return (
    <Card>
      <CardHeader title={tr('notify.cardTitle')} description={tr('notify.cardDescription', { all: LEVEL_LABELS.all, hint: LEVEL_HINTS.all.toLowerCase() })} />
      {isLoading ? (
        <Spinner className="mx-auto my-6 size-5" />
      ) : channels.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted">{tr('notify.noChannels')}</p>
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
