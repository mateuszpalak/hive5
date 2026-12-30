import { Forward } from 'lucide-react';
import type { ProviderLimitWindow, TeamMemberLimits } from '@hive/contracts';
import { Avatar, Badge, Button, cn, formatRenewsIn, limitLevel, LIST_BOX, remainingPercent, StatusDot } from '@/ui';
import { when } from './HandoffDetail';
import { memberLimitState, memberWindows } from './limits';
import { teamMessages } from './messages';

const COLUMNS = 'md:grid-cols-[minmax(0,1fr)_200px_200px_110px_7rem]';

export function MemberTable({ members, suggestedUserId, onAsk }: { members: TeamMemberLimits[]; suggestedUserId: string | null; onAsk: (m: TeamMemberLimits) => void }) {
  const { t } = teamMessages.useT();
  return (
    <div className={LIST_BOX}>
      <div className={cn('hidden h-9 items-center gap-x-4 px-4 text-xs font-medium text-subtle md:grid', COLUMNS)} aria-hidden>
        <span>{t('col.person')}</span>
        <span>{t('col.fiveHour')}</span>
        <span>{t('col.week')}</span>
        <span>{t('col.devices')}</span>
        <span />
      </div>
      <ul className="divide-y divide-line">
        {members.map((m) => (
          <MemberRow key={m.userId} m={m} suggested={suggestedUserId === m.userId} onAsk={() => onAsk(m)} />
        ))}
      </ul>
    </div>
  );
}

function statusLine(m: TeamMemberLimits, suggested: boolean): string {
  const { t } = teamMessages;
  const parts = [suggested ? t('member.mostFree') : null, m.acceptsRequests ? t('member.accepts') : t('member.notAccepts'), m.autoAcceptsViewer ? t('member.autoAcceptsYou') : null];
  return parts.filter(Boolean).join(' · ');
}

export function MemberRow({ m, suggested, onAsk }: { m: TeamMemberLimits; suggested: boolean; onAsk: () => void }) {
  const { t } = teamMessages.useT();
  const windows = memberWindows(m);
  const state = memberLimitState(windows);
  const [first, second, ...rest] = windows;
  const limitsUnknown = windows.length > 0 && windows.every((w) => remainingPercent(w.usedPercent) === null);
  const online = m.devices.filter((d) => d.online).length;
  return (
    <li className={cn('grid grid-cols-2 items-center gap-x-4 gap-y-3 px-4 py-3 md:min-h-16', COLUMNS)} data-testid="team-member">
      <div className="col-span-2 flex min-w-0 items-center gap-2.5 md:col-span-1">
        <Avatar name={m.name} src={m.avatarUrl} size="lg" />
        <div className="min-w-0 flex-1 leading-tight">
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="min-w-0 truncate text-sm font-medium">{m.me ? t('member.youName', { name: m.name }) : m.name}</span>
            {state && !limitsUnknown && <Badge tone={state.tone}>{state.label}</Badge>}
          </p>
          <p className={cn('truncate text-small', suggested ? 'text-ink' : 'text-muted')}>{statusLine(m, suggested)}</p>
        </div>
      </div>
      <div className="min-w-0">{first && <WindowMeter w={first} primary />}</div>
      <div className="min-w-0 space-y-1.5">
        {second && <WindowMeter w={second} />}
        {rest.map((w) => (
          <WindowMeter key={w.id} w={w} compact />
        ))}
      </div>
      <div className="min-w-0 text-small text-muted">
        <p className="flex items-center gap-1.5">
          <StatusDot status={online > 0 ? 'online' : 'offline'} />
          {m.devices.length === 0 ? t('member.noDevices') : online > 0 ? t('member.online', { count: online }) : t('member.offline')}
        </p>
        {m.limits && (
          <p className="truncate text-xs text-subtle" title={m.limits.stale ? t('member.stale', { when: when(m.limits.fetchedAt) }) : undefined}>
            {t(m.limits.stale ? 'member.staleShort' : 'member.readAt', { when: when(m.limits.fetchedAt) })}
          </p>
        )}
      </div>
      <div className="flex justify-end">
        {!m.me && (
          <Button size="sm" variant="secondary" icon={<Forward className="size-3.5" />} disabled={!m.acceptsRequests} onClick={onAsk}>
            {t('member.ask')}
          </Button>
        )}
      </div>
    </li>
  );
}

const FILL = { plenty: 'bg-done', low: 'bg-honey', critical: 'bg-danger', unknown: 'bg-transparent' } as const;

function WindowMeter({ w, primary = false, compact = false }: { w: ProviderLimitWindow; primary?: boolean; compact?: boolean }) {
  const { t } = teamMessages.useT();
  const left = remainingPercent(w.usedPercent);
  const used = left === null ? null : 100 - left;
  const level = limitLevel(left);
  const renews = formatRenewsIn(w.resetsAt);
  const value = used === null ? t('meter.unknown') : t('meter.used', { percent: used });
  if (compact)
    return (
      <p className="truncate font-mono text-xs text-subtle" title={w.label}>
        {w.label}: {value}
      </p>
    );
  return (
    <div className="space-y-1">
      <p className="flex items-baseline justify-between gap-2 font-mono text-xs tabular-nums">
        <span className={cn('shrink-0 whitespace-nowrap', level === 'critical' ? 'text-danger' : 'text-muted')}>{value}</span>
        {renews && <span className="min-w-0 truncate text-subtle">{renews}</span>}
      </p>
      <div
        role="progressbar"
        aria-label={w.label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={used ?? undefined}
        aria-valuetext={[value, renews].filter(Boolean).join(', ')}
        className="h-[3px] overflow-hidden rounded-[2px] bg-raised"
      >
        <div
          className={cn('h-full rounded-[2px] transition-[width] duration-500 motion-reduce:transition-none', primary || level === 'critical' ? FILL[level] : 'bg-subtle')}
          style={{ width: `${used ?? 0}%` }}
        />
      </div>
    </div>
  );
}
