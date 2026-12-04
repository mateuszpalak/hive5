import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { MessageSquareText, Palette, UserMinus } from 'lucide-react';
import { agentReplyStyleOf, CHANNEL_NOTIFICATION_LEVELS, chatAppearanceOf, defaultNotificationLevel, type ChannelNotificationLevel } from '@hive/contracts';
import { usePresence, useSession } from '@/shell';
import { Avatar, Badge, Button, Field, Select, StatusText, agentStatus, personStatus } from '@/ui';
import { chatAppearanceMessages } from '../appearance/messages';
import { ChatProfileLink } from '../components/ProfileLink';
import { effectiveLevel, LEVEL_HINTS, useSetNotificationLevel, LEVEL_LABELS } from '../components/NotificationMenu';
import { useDirectory } from '../hooks';
import { afterDaysLabel } from '../ttl';
import type { ChannelMemberInfo, ChannelSummary } from '../types';
import { chatPanelMessages } from './messages';

const { t: tr } = chatPanelMessages;

/** One member of a conversation: opens their profile dialog (PLQ-463, D61); managers can remove them. */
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
  /** after a plain click opened the profile */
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
        <Select {...p} value={current} onChange={(e) => setLevel(e.target.value as ChannelNotificationLevel)}>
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

/** what kind of conversation this is, in one sentence */
export function kindSentence(channel: ChannelSummary): string {
  const parts = [channel.kind === 'public' ? tr('kind.public') : channel.kind === 'private' ? tr('kind.private') : channel.kind === 'dm' ? tr('kind.dm') : tr('kind.group')];
  if (channel.isDefault) parts.push(tr('kind.default'));
  if (channel.archivedAt) parts.push(channel.archiveReason === 'ttl' && channel.ttlDays ? tr('kind.archivedTtl', { after: afterDaysLabel(channel.ttlDays) }) : tr('kind.archived'));
  return parts.join(' ');
}

/**
 * A per-person setting that holds for every conversation, shown read-only in a conversation's
 * options with the link to where it is changed (PLQ-603, g1 of PLQ-596). Same shape as the
 * channel's chain brake row.
 */
function GlobalSettingRow({ icon, title, value, hint, tab, change }: { icon: ReactNode; title: string; value: string; hint: string; tab: string; change: string }) {
  return (
    <section aria-label={title} className="pb-3 text-sm">
      <h3 className="flex min-h-control-md items-center gap-2 font-semibold text-fg">
        <span aria-hidden className="text-subtle [&_svg]:size-4 [&_svg]:shrink-0">
          {icon}
        </span>
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </h3>
      <p className="pl-6 text-fg">{value}</p>
      <p className="mt-0.5 pl-6 text-xs text-muted">
        {hint}{' '}
        <Link to="/settings" search={{ tab } as never} className="font-medium text-link hover:text-link-hover hover:underline">
          {change}
        </Link>
      </p>
    </section>
  );
}

/** "Conversation appearance": the person's own chat look (all conversations), changed in Settings → Appearance. */
export function AppearanceRow() {
  const { settings } = useSession();
  const a = chatAppearanceOf(settings);
  const at = chatAppearanceMessages.t;
  const value = [at(`layout.${a.layout}`), at(`size.${a.textSize}`), at(`density.${a.density}`), at(`wallpaper.${a.wallpaper}`)].join(' · ');
  return <GlobalSettingRow icon={<Palette />} title={tr('appearance')} value={value} hint={tr('appearance.hint')} tab="appearance" change={tr('appearance.change')} />;
}

/** "How agents reply to me": the person's reply style for every agent, changed in Settings → Overview and profile. */
export function ReplyStyleRow() {
  const { settings } = useSession();
  const style = agentReplyStyleOf(settings);
  return (
    <GlobalSettingRow
      icon={<MessageSquareText />}
      title={tr('dm.howReply')}
      value={style ? tr(`dm.style.${style}`) : tr('dm.replyStyleAuto')}
      hint={tr('dm.replyStyleHint')}
      tab="profile"
      change={tr('dm.replyStyleChange')}
    />
  );
}
