import type { KeyboardEvent, ReactNode } from 'react';
import { Hash, Lock, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { usePresence } from '@/shell';
import { Avatar, CountBadge, RowMenu, StatusMark, agentStatus, cn, handleRowKey, personStatus, useRowMenu, type MenuItem } from '@/ui';
import { dmPeer, isDirect } from './format';
import { useDirectory } from './hooks';
import type { ChannelSummary } from './types';
import { RowHintMark, rowHint } from './row-hint';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

const FACE_SLOT = 'grid w-6.5 shrink-0 place-items-center';

export function ConversationFace({ channel, me }: { channel: ChannelSummary; me: Id }) {
  const { data } = useDirectory();
  const peer = isDirect(channel) ? dmPeer(channel, me) : null;
  const presence = usePresence(peer?.kind === 'user' ? peer.id : null);
  if (!isDirect(channel) || !peer) {
    const Icon = !isDirect(channel) ? (channel.kind === 'private' ? Lock : Hash) : Users;
    return (
      <span aria-hidden className={cn(FACE_SLOT, 'text-subtle')}>
        <Icon className="size-3.5" />
      </span>
    );
  }
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    return <Avatar name={a?.name ?? t('agent')} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size="sm" still />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return (
    <span className={FACE_SLOT}>
      <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size="xs" status={presence} />
    </span>
  );
}

function PeerStatus({ channel, me }: { channel: ChannelSummary; me: Id }) {
  const { data } = useDirectory();
  const peer = dmPeer(channel, me);
  if (!peer) return null;
  const status = peer.kind === 'agent' ? agentStatus(data?.agents.find((x) => x.id === peer.id)) : personStatus(data?.users.find((x) => x.id === peer.id));
  return <StatusMark status={status} />;
}

export function RowBadge({ unread, mentions }: { unread: number; mentions: number }) {
  if (mentions > 0) return <CountBadge count={mentions} className="h-4 min-w-4 px-1 text-2xs shadow-none" />;
  return <CountBadge count={unread} tone="quiet" />;
}

export interface ConversationRowProps {
  channel: ChannelSummary;
  me: Id;
  title: string;
  active: boolean;
  unread: boolean;
  onOpen: () => void;
  menu?: MenuItem[];
  extra?: ReactNode;
}

export function ConversationRow({ channel: c, me, title, active, unread, onOpen, menu, extra }: ConversationRowProps) {
  const rowMenu = useRowMenu(menu);
  const hasMenu = rowMenu.has;
  const { data } = useDirectory();
  const peer = dmPeer(c, me);
  const hint = rowHint(peer?.kind === 'agent' ? data?.agents.find((x) => x.id === peer.id) : null, c.lastMessageAt);
  const countInstead = unread && hint?.kind !== 'waiting';
  return (
    <li data-chat-row className="group/row relative" onContextMenu={rowMenu.onContextMenu}>
      <button
        type="button"
        data-row-main
        aria-current={active ? 'page' : undefined}
        onClick={onOpen}
        onKeyDown={(e) => handleRowKey(e, hasMenu ? { onMenu: rowMenu.open } : {})}
        className={cn(
          'flex min-h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch',
          active ? 'bg-selected text-ink' : 'hover:bg-selected',
        )}
      >
        <ConversationFace channel={c} me={me} />
        <span className={cn('flex min-w-0 flex-1 items-center gap-1', unread ? 'font-medium text-ink' : active ? 'text-ink' : 'text-muted')}>
          <span className="min-w-0 truncate">{title}</span>
          {isDirect(c) && <PeerStatus channel={c} me={me} />}
          {extra}
        </span>
        {(countInstead || hint) && (
          <span className={cn('shrink-0', hasMenu && 'pointer-coarse:mr-8 pointer-fine:group-focus-within/row:invisible pointer-fine:group-hover/row:invisible')}>
            {countInstead ? <RowBadge unread={isDirect(c) ? Math.max(c.unread, c.mentions) : c.unread} mentions={isDirect(c) ? 0 : c.mentions} /> : hint && <RowHintMark hint={hint} />}
          </span>
        )}
      </button>
      {menu && hasMenu && (
        <RowMenu
          items={menu}
          buttonRef={rowMenu.ref}
          label={t('row.options', { name: title })}
          isolate={false}
          wrapClassName="absolute top-1/2 right-1 hidden -translate-y-1/2 group-focus-within/row:flex group-hover/row:flex has-[[aria-expanded=true]]:flex pointer-coarse:flex"
          className="grid size-5 place-items-center rounded-sm text-muted hover:bg-hover hover:text-ink pointer-coarse:size-8"
        />
      )}
    </li>
  );
}

export function onRowListKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-row-main]'));
  const i = rows.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
  rows[next]?.focus();
}

export function ConversationList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="space-y-px" onKeyDown={onRowListKeyDown}>
      {children}
    </ul>
  );
}
