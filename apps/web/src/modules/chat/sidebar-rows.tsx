import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Ellipsis, Hash, Lock, Users } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { formatDateParts, formatTime, usePresence } from '@/shell';
import { Avatar, AvatarStack, CountBadge, Menu, StatusMark, agentStatus, cn, personStatus, type MenuItem } from '@/ui';
import { dmPeer, groupMembers, isDirect, type NameLookup } from './format';
import { useDirectory } from './hooks';
import type { ChannelSummary } from './types';
import { chatSidebarMessages } from './sidebar.messages';

const { t } = chatSidebarMessages;

/**
 * D71: the conversation rows of the chat sidebar, like a messages app (a chat app): a 36 px face (an
 * agent's still mascot, a person's avatar, a `#` tile for channels), the name with the time of the
 * last message, and one muted line with that message ("You: …" for my own) and the quiet counter.
 */

const dayKey = (d: Date) => `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;

/** 14:05 today, "Yesterday", a weekday within the week, then "28 Nov" (and the year when it is not this one). */
export function compactTime(iso: string, now: Date = new Date()): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  if (dayKey(d) === dayKey(now)) return formatTime(d);
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (dayKey(d) === dayKey(yesterday)) return t('yesterday');
  const weekAgo = new Date(now);
  weekAgo.setDate(now.getDate() - 6);
  weekAgo.setHours(0, 0, 0, 0);
  if (d >= weekAgo && d <= now) return formatDateParts(d, { weekday: 'short' });
  return formatDateParts(d, { day: 'numeric', month: 'short', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) });
}

/** The muted second line: the last message, "You: …" for mine, "Name: …" where several people talk. */
export function previewLine(c: ChannelSummary, me: Id, lookup: NameLookup): string | null {
  const m = c.lastMessage;
  if (m === undefined) return null; // an older server: no preview, the row stays one line taller than the name
  if (m === null) return c.lastMessageAt ? null : t('preview.empty');
  const text = m.text || (m.attachments > 0 ? t('preview.files', { count: m.attachments }) : t('preview.writing'));
  if (m.author.kind === 'user' && m.author.id === me) return t('preview.you', { text });
  // a DM with one person or agent: the name above already says who wrote
  if (c.kind === 'dm') return text;
  const name = m.author.kind === 'system' ? '' : lookup.actorName(m.author).split(/\s+/)[0];
  return name ? t('preview.author', { name, text }) : text;
}

/** The face of a row: an agent's still plush bee (with a dot while it works), a person with presence, a `#` tile. */
export function ConversationFace({ channel, me }: { channel: ChannelSummary; me: Id }) {
  const { data } = useDirectory();
  const peer = isDirect(channel) ? dmPeer(channel, me) : null;
  const presence = usePresence(peer?.kind === 'user' ? peer.id : null);
  if (!isDirect(channel)) {
    const Icon = channel.kind === 'private' ? Lock : Hash;
    return (
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-[32%] bg-sidebar-ink/6 text-sidebar-muted">
        <Icon className="size-4" />
      </span>
    );
  }
  const group = peer ? [] : groupMembers(channel, me, data);
  if (group.length) return <AvatarStack members={group} layout="cluster" ringClassName="ring-sidebar" />;
  if (!peer) {
    return (
      <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-sidebar-ink/6 text-sidebar-muted">
        <Users className="size-4" />
      </span>
    );
  }
  if (peer.kind === 'agent') {
    const a = data?.agents.find((x) => x.id === peer.id);
    const live = a?.status === 'working' || a?.status === 'blocked' ? a.status : undefined;
    return <Avatar name={a?.name ?? t('agent')} src={a?.avatar ?? null} slug={a?.slug ?? null} kind="agent" size="md" {...(live ? { status: live } : {})} />;
  }
  const u = data?.users.find((x) => x.id === peer.id);
  return <Avatar name={u?.name ?? '?'} src={u?.avatarUrl ?? null} size="md" status={presence} />;
}

/** F11: the DM peer's status (a person's profile status, an agent's `set_status` line) as a mark */
function PeerStatus({ channel, me }: { channel: ChannelSummary; me: Id }) {
  const { data } = useDirectory();
  const peer = dmPeer(channel, me);
  if (!peer) return null;
  const status = peer.kind === 'agent' ? agentStatus(data?.agents.find((x) => x.id === peer.id)) : personStatus(data?.users.find((x) => x.id === peer.id));
  return <StatusMark status={status} />;
}

/** The counter of a row: honey only for @mentions (addressed to me), the quiet counter for the rest. */
export function RowBadge({ unread, mentions }: { unread: number; mentions: number }) {
  if (mentions > 0) return <CountBadge count={mentions} className="h-4 min-w-4 px-1 text-2xs shadow-none" />;
  return <CountBadge count={unread} tone="quiet" />;
}

export interface ConversationRowProps {
  channel: ChannelSummary;
  me: Id;
  title: string;
  lookup: NameLookup;
  active: boolean;
  /** counted as unread (bold name, the counter) */
  unread: boolean;
  onOpen: () => void;
  /** the row's own "…" menu (shown on hover / focus, always on touch) */
  menu?: MenuItem[];
  /** something after the name (e.g. a pin mark) */
  extra?: ReactNode;
}

export function ConversationRow({ channel: c, me, title, lookup, active, unread, onOpen, menu, extra }: ConversationRowProps) {
  const menuButton = useRef<HTMLButtonElement | null>(null);
  const preview = previewLine(c, me, lookup);
  const time = c.lastMessage?.createdAt ?? c.lastMessageAt;
  const hasMenu = !!menu?.length;
  return (
    <li
      data-chat-row
      className="group/row relative"
      onContextMenu={(e) => {
        if (!hasMenu) return;
        e.preventDefault();
        menuButton.current?.click();
      }}
    >
      <button
        type="button"
        data-row-main
        aria-current={active ? 'page' : undefined}
        onClick={onOpen}
        onKeyDown={(e) => {
          if (hasMenu && ((e.key === 'F10' && e.shiftKey) || e.key === 'ContextMenu')) {
            e.preventDefault();
            menuButton.current?.click();
          }
        }}
        className={cn(
          'flex min-h-11 w-full items-center gap-2.5 rounded-lg px-2 py-1 text-left transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-13',
          active ? 'bg-selected' : 'hover:bg-hover',
        )}
      >
        <ConversationFace channel={c} me={me} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex min-w-0 items-baseline gap-1.5">
            <span className={cn('flex min-w-0 flex-1 items-center gap-1 text-sm', unread ? 'font-semibold text-sidebar-ink' : active ? 'font-medium text-sidebar-ink' : 'font-medium text-sidebar-fg')}>
              <span className="min-w-0 truncate">{title}</span>
              {isDirect(c) && <PeerStatus channel={c} me={me} />}
              {extra}
            </span>
            {time && (
              <span className={cn('shrink-0 text-xs text-sidebar-muted tabular-nums', hasMenu && 'group-focus-within/row:invisible group-hover/row:invisible pointer-coarse:invisible')}>
                {compactTime(time)}
              </span>
            )}
          </span>
          {(preview !== null || unread) && (
            <span className="flex min-w-0 items-center gap-1.5">
              <span className={cn('min-w-0 flex-1 truncate text-xs', unread ? 'text-sidebar-fg' : 'text-sidebar-muted')}>{preview}</span>
              {unread && <RowBadge unread={isDirect(c) ? Math.max(c.unread, c.mentions) : c.unread} mentions={isDirect(c) ? 0 : c.mentions} />}
            </span>
          )}
        </span>
      </button>
      {hasMenu && (
        <span className="absolute top-1 right-1.5 hidden group-focus-within/row:flex group-hover/row:flex has-[[aria-expanded=true]]:flex pointer-coarse:flex">
          <Menu
            align="end"
            items={menu}
            trigger={(p) => (
              <button
                {...p}
                ref={(el) => {
                  p.ref(el);
                  menuButton.current = el;
                }}
                type="button"
                tabIndex={-1}
                aria-label={t('row.options', { name: title })}
                title={t('row.options', { name: title })}
                className="grid size-5 place-items-center rounded-md text-sidebar-muted hover:bg-hover hover:text-sidebar-ink pointer-coarse:size-8"
              >
                <Ellipsis className="size-3.5" />
              </button>
            )}
          />
        </span>
      )}
    </li>
  );
}

/** ↑/↓ (Home/End) move between the rows of one list; Tab leaves it as before. */
export function onRowListKeyDown(e: KeyboardEvent<HTMLElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const rows = Array.from(e.currentTarget.querySelectorAll<HTMLElement>('[data-row-main]'));
  const i = rows.indexOf(document.activeElement as HTMLElement);
  if (i < 0) return;
  e.preventDefault();
  const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : Math.min(rows.length - 1, Math.max(0, i + (e.key === 'ArrowDown' ? 1 : -1)));
  rows[next]?.focus();
}

/** A list of conversation rows (list semantics, arrow keys). */
export function ConversationList({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="space-y-px" onKeyDown={onRowListKeyDown}>
      {children}
    </ul>
  );
}
