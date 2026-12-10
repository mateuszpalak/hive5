import { Check, X } from 'lucide-react';
import { useRouter } from '@tanstack/react-router';
import { useOrgMembers, useSession, type IslandNotice, type NoticeSlotProps } from '@/shell';
import { Avatar, Button, toast } from '@/ui';
import { HANDOFF_STATUS, useDecideHandoff, useHandoff } from './api';
import { teamMessages } from './messages';

/**
 * Idea U4: team's part of the Notice Island: a request to run work on my account (handoff) is
 * accepted or declined in place. Accepting uses my default runner (Settings → Team limits);
 * the full form (runner, turn cap, reason) stays behind "Open".
 */

function handoffIdOf(notice: IslandNotice): string | null {
  if (notice.kind !== 'handoff' || !notice.link) return null;
  return new URLSearchParams(notice.link.split('?')[1] ?? '').get('handoff');
}

export function HandoffNoticeAvatar({ notice }: NoticeSlotProps) {
  const id = handoffIdOf(notice);
  return id ? <RequesterAvatar id={id} /> : null;
}

function RequesterAvatar({ id }: { id: string }) {
  const { data: h } = useHandoff(id);
  // PLQ-633: the requester's photo, from the org members (the handoff carries only the name)
  const members = useOrgMembers();
  if (!h) return null;
  const src = members.data?.members.find((m) => m.userId === h.requesterId)?.user.avatarUrl ?? null;
  return <Avatar name={h.requesterName} src={src} kind="user" size="sm" />;
}

export function HandoffNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const id = handoffIdOf(notice);
  return id ? <HandoffDecision id={id} onResolved={onResolved} /> : null;
}

function HandoffDecision({ id, onResolved }: { id: string; onResolved: () => void }) {
  const { t } = teamMessages.useT();
  const { user } = useSession();
  const router = useRouter();
  const q = useHandoff(id);
  const decide = useDecideHandoff();
  const h = q.data;
  if (!h) return null;
  if (h.executorId !== user.id || h.status !== 'pending') {
    return <p className="text-sm text-muted">{t('notice.notWaiting', { status: HANDOFF_STATUS[h.status].label.toLowerCase() })}</p>;
  }
  const act = (decision: 'accept' | 'reject') =>
    decide.mutate(
      { id, decision },
      {
        onSuccess: ({ handoff }) => {
          toast.success(decision === 'accept' ? t('accepted') : t('rejected'));
          onResolved();
          if (decision === 'accept' && handoff.runId) router.history.push(`/agents/runs/${handoff.runId}`);
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );
  return (
    <div className="space-y-2">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {h.agentName && (
          <>
            <dt className="text-muted">{t('agent')}</dt>
            <dd className="min-w-0 truncate">{h.agentName}</dd>
          </>
        )}
        {h.maxTurns && (
          <>
            <dt className="text-muted">{t('limit')}</dt>
            <dd>{t('turns', { count: h.maxTurns })}</dd>
          </>
        )}
      </dl>
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant="primary"
          icon={<Check className="size-4" />}
          loading={decide.isPending && decide.variables?.decision === 'accept'}
          disabled={decide.isPending}
          onClick={() => act('accept')}
        >
          {t('accept')}
        </Button>
        <Button
          size="sm"
          variant="outline"
          icon={<X className="size-4" />}
          loading={decide.isPending && decide.variables?.decision === 'reject'}
          disabled={decide.isPending}
          onClick={() => act('reject')}
        >
          {t('reject')}
        </Button>
      </div>
    </div>
  );
}
