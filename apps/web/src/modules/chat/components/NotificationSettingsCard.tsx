import { useId, useMemo, useState } from 'react';
import { Hash, Lock } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVELS, defaultNotificationLevel, type ChannelNotificationLevel, type Id } from '@hive/contracts';
import { compareText } from '@/shell';
import { ListEmpty, ListGroup, ListSection, Select, SkeletonList } from '@/ui';
import { isDirect } from '../format';
import { useChannels } from '../hooks';
import type { ChannelSummary } from '../types';
import { effectiveLevel, LEVEL_HINTS, LEVEL_LABELS, useSetNotificationLevel } from './NotificationMenu';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

const changed = (c: ChannelSummary) => effectiveLevel(c) !== defaultNotificationLevel(c.kind);

function ChannelRow({ channel, focus, onChanged }: { channel: ChannelSummary; focus: boolean; onChanged: () => void }) {
  const set = useSetNotificationLevel(channel);
  const def = defaultNotificationLevel(channel.kind);
  return (
    <li className="flex min-h-10 items-center gap-3 px-4 py-1.5">
      <span className="flex min-w-0 flex-1 items-center gap-1.5 text-sm">
        {channel.kind === 'private' ? <Lock className="size-3.5 shrink-0 text-muted" /> : <Hash className="size-3.5 shrink-0 text-muted" />}
        <span className="truncate">{channel.name}</span>
      </span>
      <Select
        autoFocus={focus}
        aria-label={tr('notify.channelSelect', { name: channel.name })}
        controlSize="sm"
        className="w-auto shrink-0 pr-8 text-xs"
        value={effectiveLevel(channel)}
        onChange={(e) => {
          onChanged();
          set(e.target.value as ChannelNotificationLevel);
        }}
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

export function NotificationSettingsCard() {
  const { data, isLoading } = useChannels();
  const [touched, setTouched] = useState<readonly Id[]>([]);
  const [added, setAdded] = useState<Id | null>(null);
  const addId = useId();
  const channels = useMemo(() => (data ?? []).filter((c) => c.isMember && !isDirect(c) && !c.archivedAt).sort((a, b) => compareText(a.name, b.name)), [data]);
  const exceptions = channels.filter((c) => changed(c) || touched.includes(c.id));
  const rest = channels.filter((c) => !exceptions.includes(c));
  const keep = (id: Id) => setTouched((ids) => (ids.includes(id) ? ids : [...ids, id]));
  return (
    <ListSection title={tr('notify.cardTitle')} description={tr('notify.cardDescription', { all: LEVEL_LABELS.all, hint: LEVEL_HINTS.all.toLowerCase() })}>
      {isLoading ? (
        <SkeletonList rows={1} heading={false} />
      ) : channels.length === 0 ? (
        <ListEmpty icon={<Hash />}>{tr('notify.noChannels')}</ListEmpty>
      ) : (
        <ListGroup aria-label={tr('notify.cardTitle')}>
          {exceptions.map((c) => (
            <ChannelRow key={c.id} channel={c} focus={c.id === added} onChanged={() => keep(c.id)} />
          ))}
          {rest.length > 0 && (
            <li className="flex min-h-12 flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
              <span className="min-w-0 flex-1 basis-56">
                <label htmlFor={addId} className="block text-sm font-medium">
                  {tr('notify.addException')}
                </label>
                <span className="block text-xs text-muted">{tr('notify.cardRest')}</span>
              </span>
              <Select
                id={addId}
                controlSize="sm"
                className="w-auto max-w-full shrink-0 pr-8 text-xs"
                value=""
                onChange={(e) => {
                  keep(e.target.value);
                  setAdded(e.target.value);
                }}
              >
                <option value="" disabled>
                  {tr('notify.chooseChannel')}
                </option>
                {rest.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </Select>
            </li>
          )}
        </ListGroup>
      )}
    </ListSection>
  );
}
