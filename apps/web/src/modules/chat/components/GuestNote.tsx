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

/**
 * An agent @mentioned in a private conversation it is not part of answers that one message as a
 * guest (`metadata.guest`) and does not join — a 1:1 stays a 1:1. The note says so and offers a
 * separate group conversation with the guest for a lasting 3-way talk.
 */
export function isGuestReply(m: Pick<ChatMessage, 'author' | 'metadata'>): boolean {
  return m.author.kind === 'agent' && m.metadata?.['guest'] === true;
}

/** members of the group DM „this conversation + the guest”, without me (POST /dms adds me) */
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
    <span
      className="rounded border border-border px-1 text-[10px] font-semibold tracking-wide text-muted uppercase"
      title="Zaproszony @wzmianką — odpowiada tylko na tę wiadomość i nie jest uczestnikiem rozmowy"
    >
      gość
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
  const who = invitedBy === user.id ? 'Ciebie' : invitedBy ? lookup.userName(invitedBy) : null;
  const target = channel && isDirect(channel) ? groupWithGuest(channel.members, guestId, user.id) : null;
  const start = useMutation({
    mutationFn: () => chatApi.openDm(target!),
    onSuccess: (c) => {
      void qc.invalidateQueries({ queryKey: chatKeys.channels(org.id) });
      void navigate({ to: '/chat/$channelId', params: { channelId: c.id } });
    },
    onError: (err) => toast.error('Nie udało się utworzyć rozmowy grupowej', { description: (err as Error).message }),
  });
  return (
    <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
      <span className="min-w-0">{who ? `Gość zaproszony @wzmianką przez ${who}` : 'Gość zaproszony @wzmianką'} tylko do tej wiadomości — nie dołączył do rozmowy.</span>
      {target && target.length > 0 && target.length <= 8 && (
        <Button
          variant="ghost"
          size="sm"
          className="max-w-full min-w-0 px-2 text-xs text-fg"
          title="Osobna rozmowa grupowa — ta rozmowa zostaje bez zmian"
          icon={<UserPlus className="size-3.5" aria-hidden />}
          loading={start.isPending}
          onClick={() => start.mutate()}
        >
          <span className="truncate">Utwórz rozmowę grupową z @{guestName}</span>
        </Button>
      )}
    </div>
  );
}
