import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, Users } from 'lucide-react';
import type { TeamMemberLimits } from '@hive/contracts';
import { HandoffDialog, useTeamLimits } from '@/shell';
import { Button, Card, CardHeader, CountBadge, EmptyState, Spinner } from '@/ui';
import { useHandoffs } from './api';
import { MemberRow } from './TeamPage';
import { teamMessages } from './messages';

/**
 * "Team limits" on the Dashboard's Overview, right below "My limits" (slot `dashboard.limits`, D59):
 * the colleagues who share their limits (the same rows as /team) and the requests waiting for me. The
 * full page (/team: handoff history, my requests) stays one click away and as a deep link.
 */
export function TeamLimitsCard() {
  const { t } = teamMessages.useT();
  const limits = useTeamLimits();
  const incoming = useHandoffs('incoming');
  const [askingFor, setAskingFor] = useState<TeamMemberLimits | null>(null);
  const others = (limits.data?.members ?? []).filter((m) => !m.me);
  const pending = (incoming.data ?? []).filter((h) => h.status === 'pending').length;
  return (
    <Card>
      <CardHeader
        title={
          <span className="inline-flex items-center gap-2">
            {t('teamLimits')}
            <CountBadge count={pending} />
          </span>
        }
        actions={
          <Link to="/team">
            <Button size="sm" variant="ghost" icon={<ArrowRight className="size-4" />}>
              {t('card.open')}
            </Button>
          </Link>
        }
      />
      {pending > 0 && (
        <Link to="/team" className="block border-b border-border px-4 py-2.5 text-sm font-medium text-fg hover:bg-surface-2">
          {t('card.pending', { count: pending })}
        </Link>
      )}
      {limits.isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : others.length === 0 ? (
        <EmptyState size="sm" className="py-6" icon={<Users />} title={t('page.noneSharing')} description={t('page.noneSharingHint')} />
      ) : (
        <ul className="divide-y divide-border">
          {others.map((m) => (
            <MemberRow key={m.userId} m={m} compact suggested={limits.data?.suggestedUserId === m.userId} onAsk={() => setAskingFor(m)} />
          ))}
        </ul>
      )}
      {askingFor && <HandoffDialog target={{ kind: 'manual', title: t('page.handoffFor', { name: askingFor.name }) }} needsPrompt executorId={askingFor.userId} onClose={() => setAskingFor(null)} />}
    </Card>
  );
}
