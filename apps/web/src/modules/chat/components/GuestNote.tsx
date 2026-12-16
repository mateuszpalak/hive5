import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { UserPlus } from 'lucide-react';
import type { Id, Mention } from '@hive/contracts';
import { useSession } from '@/shell';
import { Button, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { isDirect, type NameLookup } from '../format';
import { useChannelSummary } from '../hooks';
import type { ChatMessage } from '../types';
import { chatComponentMessages } from './messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = chatComponentMessages;

export function isGuestReply(m: Pick<ChatMessage, 'author' | 'metadata'>): boolean {
  return m.author.kind === 'agent' && m.metadata?.['guest'] === true;
}

export function groupWithGuest(members: Mention[] | undefined, guestId: Id, me: Id): Mention[] {
  const out: Mention[] = [];
  const seen = new Set<string>();
  for (const m of [...(members ?? []), { kind: 'agent' as const, id: guestId }]) {
    const key = `${m.kind}:${m.id}`;
    if ((m.kind === 'user' && m.id === me) || seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

export function GuestBadge() {
  return (
    <span className="rounded border border-border px-1 text-[10px] font-semibold tracking-wide text-muted uppercase" title={tr('guest.title')}>
      {tr('guest.badge')}
    </span>
  );
}

export function GuestNote({ m, lookup }: { m: ChatMessage; lookup: NameLookup }) {
  const { user, org } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const channel = useChannelSummary(m.channelId);
  const guestId = m.author.id!;
  const guestName = lookup.agentName(guestId);
  const invitedBy = typeof m.metadata?.['invitedBy'] === 'string' ? (m.metadata['invitedBy'] as Id) : null;
  const who = invitedBy === user.id ? tr('guest.you') : invitedBy ? lookup.userName(invitedBy) : null;
  const target = channel && isDirect(channel) ? groupWithGuest(channel.members, guestId, user.id) : null;
  const start = useMutation({
    mutationFn: () => chatApi.openDm(target!),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void navigate({ to: '/chat/$channelId', params: { channelId: c.id } });
    },
    onError: (err) => toast.error(tr('guest.createFailed'), { description: errorMessage(err) }),
  });
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span className="min-w-0">{who ? tr('guest.invitedBy', { name: who }) : tr('guest.invited')}</span>
      {target && target.length > 0 && target.length <= 8 && (
        <Button
          variant="ghost"
          size="sm"
          className="max-w-full min-w-0 px-2 text-xs text-fg"
          title={tr('guest.groupTitle')}
          icon={<UserPlus className="size-3.5" aria-hidden />}
          loading={start.isPending}
          onClick={() => start.mutate()}
        >
          <span className="truncate">{tr('guest.group', { name: guestName })}</span>
        </Button>
      )}
    </div>
  );
}
