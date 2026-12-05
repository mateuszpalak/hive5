import { UserMinus } from 'lucide-react';
import { usePresence } from '@/shell';
import { Avatar, Badge, Button, StatusText, agentStatus, personStatus } from '@/ui';
import { ChatProfileLink } from '../components/ProfileLink';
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

/** what kind of conversation this is, in one sentence */
export function kindSentence(channel: ChannelSummary): string {
  const parts = [channel.kind === 'public' ? tr('kind.public') : channel.kind === 'private' ? tr('kind.private') : channel.kind === 'dm' ? tr('kind.dm') : tr('kind.group')];
  if (channel.isDefault) parts.push(tr('kind.default'));
  if (channel.archivedAt) parts.push(channel.archiveReason === 'ttl' && channel.ttlDays ? tr('kind.archivedTtl', { after: afterDaysLabel(channel.ttlDays) }) : tr('kind.archived'));
  return parts.join(' ');
}
