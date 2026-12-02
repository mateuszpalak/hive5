import { useRouter } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { UserMinus } from 'lucide-react';
import { CHANNEL_NOTIFICATION_LEVELS, defaultNotificationLevel, type ChannelNotificationLevel } from '@hive/contracts';
import { RunnerSelect, ServerSandboxWarning, usePresence, useSession } from '@/shell';
import { Avatar, Badge, Button, Field, Select, StatusText, agentStatus, personStatus, toast } from '@/ui';
import { chatApi } from '../api';
import { AppearanceControls } from '../appearance/AppearanceControls';
import { useChatAppearance } from '../appearance/appearance';
import { ChatProfileLink } from '../components/ProfileLink';
import { patchChannel } from '../cache';
import { effectiveLevel, LEVEL_HINTS, useSetNotificationLevel, LEVEL_LABELS } from '../components/NotificationMenu';
import { isDirect } from '../format';
import { useDirectory } from '../hooks';
import { afterDaysLabel } from '../ttl';
import type { ChannelMemberInfo, ChannelSummary } from '../types';
import { chatPanelMessages } from './messages';

const { t: tr } = chatPanelMessages;

/** One member of a conversation: opens their profile in the right sidebar (PLQ-463); managers can remove them. */
export function MemberRow({
  m,
  canRemove,
  onRemove,
  isMe,
  onOpenProfile,
}: {
  m: ChannelMemberInfo;
  canRemove: boolean;
  onRemove: () => void;
  isMe: boolean;
  /** after a plain click opened the profile (a dialog closes so the sidebar is visible) */
  onOpenProfile?: () => void;
}) {
  const presence = usePresence(m.kind === 'user' ? m.id : null);
  const { data: directory } = useDirectory();
  const status = m.kind === 'agent' ? agentStatus(directory?.agents.find((a) => a.id === m.id)) : personStatus(directory?.users.find((u) => u.id === m.id));
  return (
    <li className="flex items-center gap-3 px-3 py-2">
      <ChatProfileLink
        target={{ kind: m.kind, id: m.id }}
        name={m.name}
        labelled
        {...(onOpenProfile ? { onOpen: onOpenProfile } : {})}
        className="-m-1 flex min-w-0 flex-1 items-center gap-3 rounded-lg p-1 hover:bg-surface-2"
      >
        <Avatar name={m.name} src={m.avatarUrl} size="sm" kind={m.kind} {...(m.kind === 'user' ? { status: presence } : {})} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">
            {m.name} {isMe && <span className="font-normal text-subtle">{tr('member.you')}</span>}
          </span>
          <span className="flex min-w-0 gap-1 text-xs text-subtle">
            <span className="shrink-0">{m.kind === 'agent' ? tr('member.agent') : m.role === 'owner' ? tr('member.owner') : tr('member.member')}</span>
            {status && (
              <>
                <span aria-hidden>·</span>
                <StatusText status={status} className="min-w-0 text-muted" />
              </>
            )}
          </span>
        </span>
      </ChatProfileLink>
      {m.kind === 'agent' && <Badge>{tr('member.badge')}</Badge>}
      {canRemove && (
        <Button variant="ghost" size="icon-sm" onClick={onRemove} aria-label={tr('member.remove', { name: m.name })} title={tr('member.removeTitle')}>
          <UserMinus className="size-4" />
        </Button>
      )}
    </li>
  );
}

/** "My notifications": what notifies me in this conversation (members only). */
export function NotificationLevelField({ channel, label = tr('myNotifications') }: { channel: ChannelSummary; label?: string }) {
  const setLevel = useSetNotificationLevel(channel);
  const current = effectiveLevel(channel);
  const def = defaultNotificationLevel(channel.kind);
  return (
    <Field label={label} help={LEVEL_HINTS[current]}>
      {(p) => (
        <Select
          {...p}
          value={current}
          onChange={(e) => {
            const level = e.target.value as ChannelNotificationLevel;
            setLevel(level === def ? null : level);
          }}
        >
          {CHANNEL_NOTIFICATION_LEVELS.map((l) => (
            <option key={l} value={l}>
              {LEVEL_LABELS[l]}
              {l === def ? tr('defaultSuffix') : ''}
            </option>
          ))}
        </Select>
      )}
    </Field>
  );
}

/** "Where the agents work": the computer the conversation's agents run on (saved at once). */
export function RunnerField({ channel, autoFocus, label = tr('whereAgentsWork') }: { channel: ChannelSummary; autoFocus?: boolean; label?: string }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const direct = isDirect(channel);
  return (
    <Field label={label} help={direct ? tr('runner.dmHint') : tr('runner.channelHint')}>
      {(p) => (
        <>
          <RunnerSelect
            {...p}
            autoFocus={autoFocus}
            value={channel.agentRunner ?? null}
            defaultLabel={tr('runner.default')}
            onChange={(runner) =>
              void chatApi
                .setAgentRunner(channel.id, runner)
                .then((c) => {
                  patchChannel(qc, org.id, channel.id, (x) => ({ ...x, agentRunner: c.agentRunner ?? null }));
                  toast.success(tr('runner.saved'));
                })
                .catch((err: Error) => toast.error(tr('saveFailed'), { description: err.message }))
            }
          />
          <ServerSandboxWarning target={channel.agentRunner ?? null} />
        </>
      )}
    </Field>
  );
}

/** what kind of conversation this is, in one sentence */
export function kindSentence(channel: ChannelSummary): string {
  const parts = [channel.kind === 'public' ? tr('kind.public') : channel.kind === 'private' ? tr('kind.private') : channel.kind === 'dm' ? tr('kind.dm') : tr('kind.group')];
  if (channel.isDefault) parts.push(tr('kind.default'));
  if (channel.archivedAt) parts.push(channel.archiveReason === 'ttl' && channel.ttlDays ? tr('kind.archivedTtl', { after: afterDaysLabel(channel.ttlDays) }) : tr('kind.archived'));
  return parts.join(' ');
}

/** "Conversation appearance": the person's own chat look, applied to the conversation next to the panel. */
export function AppearanceSection() {
  const [appearance, set] = useChatAppearance();
  const router = useRouter();
  return (
    <div className="space-y-3">
      <p className="text-xs text-muted">{tr('appearance.hint')}</p>
      <AppearanceControls value={appearance} onChange={set} />
      <Button variant="ghost" size="sm" className="-ml-2.5" onClick={() => router.history.push('/settings?tab=appearance')}>
        {tr('appearance.openSettings')}
      </Button>
    </div>
  );
}
