import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { Hash, Lock, MessageCircle, MessagesSquare } from 'lucide-react';
import { markdownToPlain, useServerCapability, useSession } from '@/shell';
import { Avatar, cn } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { channelTitle, isDirect, type NameLookup } from '../format';
import { useChannelSummary, useConversations, useDirectory, useLookup } from '../hooks';
import { conversationLabel } from '../conversations';
import { stripMarkup } from '../mentions';
import type { ChatPermalink } from '../permalink';
import type { ChannelSummary } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

const pill = 'inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-surface-2 px-1.5 py-px align-middle text-[13px] leading-5 no-underline';

function snippetOf(body: string): string {
  const plain = markdownToPlain(stripMarkup(body)).replace(/\s+/g, ' ').trim();
  return plain.length > 80 ? `${plain.slice(0, 79)}…` : plain;
}

function placeLabel(channel: ChannelSummary, me: string, lookup: NameLookup): string {
  return isDirect(channel) ? channelTitle(channel, me, lookup) : `#${channel.name}`;
}

/** No access, deleted or unknown: says so without showing anything of the message. */
function Unavailable({ label }: { label: string }) {
  return (
    <span className={cn(pill, 'text-muted')} data-permalink="unavailable">
      <Lock className="size-3.5 shrink-0 text-subtle" aria-hidden />
      {label}
    </span>
  );
}

/**
 * U9: a pasted link to a Hive5 message (or DM tab) as a compact pill: author, snippet, where.
 * Content comes from the API with the viewer's permissions: no access means "Message unavailable".
 */
export function MessageRef({ link }: { link: ChatPermalink }) {
  return link.messageId ? <MessagePill link={link} /> : <ConversationPill link={link} />;
}

function PillLink({ link, label, children }: { link: ChatPermalink; label: string; children: ReactNode }) {
  const navigate = useNavigate();
  const href = `/chat/${link.channelId}?${new URLSearchParams(link.search as Record<string, string>).toString()}`;
  return (
    <a
      href={href}
      aria-label={label}
      title={label}
      data-permalink="message"
      className={cn(pill, 'text-fg transition-colors hover:border-subtle/50 hover:bg-surface-3 focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none')}
      onClick={(e) => {
        e.preventDefault();
        void navigate({ to: '/chat/$channelId', params: { channelId: link.channelId }, search: link.search } as never);
      }}
    >
      {children}
    </a>
  );
}

function MessagePill({ link }: { link: ChatPermalink }) {
  const { user } = useSession();
  const lookup = useLookup();
  const directory = useDirectory().data;
  const message = useQuery({ queryKey: ['chat', 'message-ref', link.messageId], queryFn: () => chatApi.message(link.messageId!), retry: false, staleTime: 60_000 });
  const listed = useChannelSummary(link.channelId);
  // a public channel I have not joined is not in my list
  const details = useQuery({
    queryKey: chatKeys.channel(link.channelId),
    queryFn: () => chatApi.channel(link.channelId),
    enabled: message.isSuccess && !listed,
    retry: false,
    staleTime: 60_000,
  });
  const channel = listed ?? details.data?.channel;

  if (message.isError) return <Unavailable label={tr('ref.unavailable')} />;
  if (!message.data) {
    return (
      <span className={cn(pill, 'text-subtle')} aria-busy>
        <MessageCircle className="size-3.5 shrink-0" aria-hidden />
        {tr('ref.loading')}
      </span>
    );
  }
  const m = message.data;
  if (m.channelId !== link.channelId) return <Unavailable label={tr('ref.unavailable')} />;
  if (m.deletedAt) return <Unavailable label={tr('ref.deleted')} />;
  const author = lookup.actorName(m.author);
  const agent = m.author.kind === 'agent' ? directory?.agents.find((a) => a.id === m.author.id) : undefined;
  const avatar = m.author.kind === 'user' ? (directory?.users.find((u) => u.id === m.author.id)?.avatarUrl ?? null) : (agent?.avatar ?? null);
  const where = channel ? placeLabel(channel, user.id, lookup) : null;
  const snippet = snippetOf(m.body) || (m.attachments.length ? tr('ref.attachments', { count: m.attachments.length }) : '');
  return (
    <PillLink link={link} label={tr('ref.label', { author, where: where ? tr('ref.in', { place: where }) : '', snippet: snippet ? `: ${snippet}` : '' })}>
      <Avatar name={author} src={avatar} slug={agent?.slug ?? null} kind={m.author.kind === 'agent' ? 'agent' : 'user'} size="xs" className="size-4 text-[9px]" />
      <span className="shrink-0 font-medium">{author}</span>
      {snippet && <span className="min-w-0 max-w-[32ch] truncate text-muted">{snippet}</span>}
      {where && (
        <span className="flex min-w-0 shrink items-center gap-0.5 text-xs text-subtle">
          {channel && !isDirect(channel) ? <Hash className="size-3 shrink-0" aria-hidden /> : <MessagesSquare className="size-3 shrink-0" aria-hidden />}
          <span className="max-w-[18ch] truncate">{channel && !isDirect(channel) ? channel.name : where}</span>
        </span>
      )}
    </PillLink>
  );
}

/** `?c=` — a tab of a private conversation (only its members see it). */
function ConversationPill({ link }: { link: ChatPermalink }) {
  const { user } = useSession();
  const lookup = useLookup();
  const channel = useChannelSummary(link.channelId);
  const dmTabs = useServerCapability('dm-tabs') !== false;
  const tabs = useConversations(link.channelId, Boolean(dmTabs && channel && isDirect(channel) && channel.isMember));
  if (!channel || !isDirect(channel) || !channel.isMember) return <Unavailable label={tr('ref.conversationUnavailable')} />;
  const tab = tabs.data?.conversations.find((c) => c.id === link.conversationId);
  if (tabs.isSuccess && !tab) return <Unavailable label={tr('ref.conversationUnavailable')} />;
  const where = placeLabel(channel, user.id, lookup);
  const title = tab ? conversationLabel(tab) : tr('ref.conversation');
  return (
    <PillLink link={link} label={tr('ref.conversationLabel', { title, place: where })}>
      <MessagesSquare className="size-3.5 shrink-0 text-subtle" aria-hidden />
      <span className="max-w-[28ch] truncate font-medium">{title}</span>
      <span className="max-w-[18ch] truncate text-xs text-subtle">{where}</span>
    </PillLink>
  );
}
