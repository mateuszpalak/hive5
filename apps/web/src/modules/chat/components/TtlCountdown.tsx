import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Hourglass } from 'lucide-react';
import { formatDateParts, useSession } from '@/shell';
import { Button, cn, toast } from '@/ui';
import { chatApi, chatKeys } from '../api';
import { patchChannel } from '../cache';
import { daysLabel, ttlCountdown } from '../ttl';
import type { ChannelSummary } from '../types';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

function useNow(everyMs = 60_000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), everyMs);
    return () => clearInterval(t);
  }, [everyMs]);
  return now;
}

/**
 * Header countdown of a temporary channel (PLAN §15.1 p.5) with "Extend": restarts the
 * inactivity TTL in one click.
 */
export function TtlCountdown({ channel, canExtend, className }: { channel: ChannelSummary; canExtend: boolean; className?: string }) {
  const now = useNow();
  const qc = useQueryClient();
  const { org } = useSession();
  const countdown = ttlCountdown(channel, now);
  const extend = useMutation({
    mutationFn: () => chatApi.extendChannel(channel.id),
    onSuccess: (c) => {
      patchChannel(qc, org.id, channel.id, (x) => ({ ...x, lastActivityAt: c.lastActivityAt ?? null, expiresAt: c.expiresAt ?? null, ttlDays: c.ttlDays ?? null }));
      void qc.invalidateQueries({ queryKey: chatKeys.channel(channel.id) });
      toast.success(tr('ttl.extended', { name: c.name, days: daysLabel(c.ttlDays ?? 0) }));
    },
    onError: (err) => toast.error(tr('ttl.extendFailed'), { description: (err as Error).message }),
  });
  if (!countdown) return null;
  const title = tr('ttl.title', { days: daysLabel(channel.ttlDays ?? 0), when: channel.expiresAt ? ` (${formatDateParts(channel.expiresAt, { dateStyle: 'medium', timeStyle: 'short' })})` : '' });
  return (
    <div
      className={cn(
        'flex items-center gap-1 rounded-lg border px-1.5 py-0.5 text-xs',
        countdown.urgent ? 'border-danger/40 bg-danger-soft text-danger' : 'border-border bg-surface-2 text-muted',
        className,
      )}
      title={title}
    >
      <Hourglass className="size-3.5 shrink-0" aria-hidden />
      <span className="whitespace-nowrap">{countdown.label}</span>
      {canExtend && (
        <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" loading={extend.isPending} onClick={() => extend.mutate()}>
          {tr('ttl.extend')}
        </Button>
      )}
    </div>
  );
}
