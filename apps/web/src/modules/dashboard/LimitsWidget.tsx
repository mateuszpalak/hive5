import { useRouter } from '@tanstack/react-router';
import { Gauge } from 'lucide-react';
import type { DashboardData, ProviderLimits } from '@hive/contracts';
import { ModuleSlot } from '@/shell';
import { Button, Card, CardHeader, EmptyState, LimitMeter } from '@/ui';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';

/**
 * "My Claude limits": each usage window (5 h session, weekly …) as a bar of what is still left,
 * coloured by `limitLevel` (> 50 % green, 20–50 % amber, < 20 % red) with text + icon alongside. Its
 * header links to the team's limits (/team): the team module fills the `dashboard.limits` slot (D59).
 */
export function LimitsWidget({ limits, team, now }: { limits: ProviderLimits | null; team: DashboardData['teamLimits']; now?: number }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const windows = limits?.windows ?? [];
  // PLQ-576 (D60): where the reading came from (limits come from the person's devices)
  const origin = windows.length ? limits?.origin : undefined;
  const when = limits ? relativeTime(limits.fetchedAt, now) : '';
  const source = origin?.kind === 'device' && origin.deviceName ? t('limits.fromDevice', { device: origin.deviceName, when }) : origin?.kind === 'server' ? t('limits.fromServer', { when }) : null;
  return (
    <Card>
      <CardHeader title={t('widget.limits')} actions={<ModuleSlot name="dashboard.limits" props={{}} />} />
      {windows.length === 0 ? (
        <EmptyState
          size="sm"
          icon={<Gauge />}
          title={t('limits.unknown')}
          description={t('limits.unknownHint')}
          action={
            <Button size="sm" variant="secondary" onClick={() => router.history.push('/settings?tab=ai-accounts')}>
              {t('connectClaude')}
            </Button>
          }
        />
      ) : (
        <div className="space-y-4 p-4">
          {windows.map((w) => (
            <LimitMeter key={w.id} label={w.label} usedPercent={w.usedPercent} resetsAt={w.resetsAt} {...(now !== undefined ? { now } : {})} />
          ))}
        </div>
      )}
      {(limits?.stale || source || (team && team.visible > 0)) && (
        <div className="space-y-1 border-t border-border px-4 py-3 text-xs text-muted">
          {source && <p>{source}</p>}
          {limits?.stale && <p>{t('limits.stale', { when: relativeTime(limits.fetchedAt, now) })}</p>}
          {team && team.visible > 0 && (
            <p className="tabular-nums">
              {t('limits.sharers', { count: team.visible })}
              {team.available !== null ? t('limits.mostFree', { percent: team.available }) : ''}.
            </p>
          )}
        </div>
      )}
    </Card>
  );
}
