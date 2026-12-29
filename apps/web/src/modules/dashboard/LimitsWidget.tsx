import { useRouter } from '@tanstack/react-router';
import type { DashboardData, ProviderLimits } from '@hive/contracts';
import { ModuleSlot } from '@/shell';
import { Button, cn, LimitMeter } from '@/ui';
import { HomeSection } from './HomeSection';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';

export function LimitsWidget({ limits, team, now }: { limits: ProviderLimits | null; team: DashboardData['teamLimits']; now?: number }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  const windows = limits?.windows ?? [];
  const origin = windows.length ? limits?.origin : undefined;
  const when = limits ? relativeTime(limits.fetchedAt, now) : '';
  const source = origin?.kind === 'device' && origin.deviceName ? t('limits.fromDevice', { device: origin.deviceName, when }) : origin?.kind === 'server' ? t('limits.fromServer', { when }) : null;
  const notes = limits?.stale || source || (team && team.visible > 0);
  return (
    <HomeSection title={t('widget.limits')} actions={<ModuleSlot name="dashboard.limits" props={{}} />}>
      {windows.length === 0 && (
        <p className="flex items-center justify-between gap-3 py-2.5 text-sm text-muted" title={t('limits.unknownHint')}>
          {t('limits.unknown')}
          <Button size="sm" variant="outline" onClick={() => router.history.push('/settings?tab=ai-accounts')}>
            {t('connectClaude')}
          </Button>
        </p>
      )}
      {windows.length > 0 || notes ? (
        <div className={cn(windows.length > 0 && 'mt-3 rounded-lg border border-line')}>
          {windows.length > 0 && (
            <div className="space-y-4 p-4">
              {windows.map((w) => (
                <LimitMeter key={w.id} label={w.label} usedPercent={w.usedPercent} resetsAt={w.resetsAt} {...(now !== undefined ? { now } : {})} />
              ))}
            </div>
          )}
          {notes && (
            <div className={cn('space-y-1 text-xs text-muted', windows.length > 0 && 'border-t border-border-faint px-4 py-3')}>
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
        </div>
      ) : null}
    </HomeSection>
  );
}
