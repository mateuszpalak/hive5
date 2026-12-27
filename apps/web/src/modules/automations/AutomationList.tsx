import { formatDateParts } from '@/shell';
import { Avatar, Badge, Switch, cn, toast } from '@/ui';
import { useSaveAutomation } from './api';
import { RUN_STATUS, timeAgo } from './logic';
import type { AutomationDef, RunStatus } from './types';
import { automationsMessages } from './messages';
import { automationsListMessages } from './list.messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = automationsMessages;
const { t } = automationsListMessages;

const DOT: Record<RunStatus, string> = {
  running: 'bg-working',
  succeeded: 'bg-done',
  failed: 'bg-danger',
  no_changes: 'bg-idle',
  waiting: 'bg-idle',
  blocked: 'bg-danger',
};

export function RunDot({ status, className }: { status: RunStatus; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-1.5 shrink-0 rounded-full', DOT[status], className)} />;
}

export function LastRun({ automation: a, className }: { automation: Pick<AutomationDef, 'lastStatus' | 'lastRunAt'>; className?: string }) {
  if (!a.lastStatus) return <span className={cn('min-w-0 truncate text-small text-subtle', className)}>{t('notRun')}</span>;
  return (
    <span
      className={cn('inline-flex min-w-0 items-center gap-1.5 text-small', a.lastStatus === 'failed' ? 'text-danger' : 'text-muted', className)}
      title={a.lastRunAt ? timeAgo(a.lastRunAt) : undefined}
    >
      <RunDot status={a.lastStatus} />
      <span className="truncate">{RUN_STATUS[a.lastStatus].label}</span>
    </span>
  );
}

export function nextRunLabel(a: Pick<AutomationDef, 'enabled' | 'nextRunAt' | 'trigger'>): string {
  if (!a.enabled) return t('off');
  if (a.nextRunAt) return formatDateParts(a.nextRunAt, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
  return a.trigger.kind === 'schedule' ? t('noNextRun') : t('onEvent');
}

const CELL = {
  owner: 'hidden w-36 shrink-0 @lg:flex',
  next: 'hidden w-28 shrink-0 @xl:block',
  last: 'hidden w-28 shrink-0 @md:flex',
};

export function AutomationListHeader() {
  return (
    <div aria-hidden className="flex h-8 items-center gap-3.5 border-b border-line px-2 text-xs font-medium text-subtle">
      <span className="w-[34px] shrink-0" />
      <span className="min-w-0 flex-1">{t('column.name')}</span>
      <span className={CELL.owner}>{t('column.owner')}</span>
      <span className={CELL.next}>{t('column.next')}</span>
      <span className={CELL.last}>{t('column.last')}</span>
    </div>
  );
}

function OwnerAvatar({ owner }: { owner: { name: string; avatarUrl: string | null } }) {
  return <Avatar name={owner.name} src={owner.avatarUrl} size="xs" />;
}

export interface AutomationRowProps {
  automation: AutomationDef;
  flow: string;
  projectName: string | undefined;
  owner: { name: string; avatarUrl: string | null } | undefined;
  mine?: boolean;
  canEdit: boolean;
  selected?: boolean;
  onSelect?: () => void;
}

export function AutomationRow({ automation: a, flow, projectName, owner, mine, canEdit, selected, onSelect }: AutomationRowProps) {
  const save = useSaveAutomation();
  const onBehalf = owner && tr('runsOnBehalfOf2', { ownerName: owner.name });
  return (
    <li
      aria-current={selected || undefined}
      className={cn(
        'group/row relative flex min-h-[62px] items-center gap-3.5 rounded-sm border-b border-line px-2 py-2 transition-colors motion-reduce:transition-none',
        selected ? 'bg-selected' : 'hover:bg-selected',
      )}
    >
      <span className="relative z-1 flex w-[34px] shrink-0 justify-center">
        {canEdit ? (
          <Switch
            checked={a.enabled}
            disabled={save.isPending}
            label={a.enabled ? tr('turnTheAutomationOff') : tr('turnTheAutomationOn')}
            onChange={(enabled) =>
              save.mutate(
                { id: a.id, input: { enabled } },
                { onSuccess: () => toast.success(enabled ? tr('turnedOn') : tr('turnedOff')), onError: (err) => toast.error(tr('couldNotChange'), { description: errorMessage(err) }) },
              )
            }
          />
        ) : (
          <Badge tone={a.enabled ? 'success' : 'idle'}>{a.enabled ? tr('on') : tr('off')}</Badge>
        )}
      </span>
      <span className="min-w-0 flex-1 leading-tight">
        <span className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onSelect}
            aria-label={t('select', { name: a.name })}
            className={cn(
              'min-w-0 truncate text-left text-sm font-medium outline-none after:absolute after:inset-0 after:rounded-[inherit] after:content-[""] focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset',
              a.enabled ? 'text-ink' : 'text-muted',
            )}
          >
            {a.name}
          </button>
          {projectName && <Badge className="relative z-1 max-sm:hidden">{projectName}</Badge>}
          {a.catalogSlug && <Badge className="relative z-1 max-sm:hidden">Marketplace</Badge>}
          {a.catalogSlug && (a.configMissing?.length ?? 0) > 0 && (
            <Badge tone="warning" className="relative z-1">
              {tr('needsSetup')}
            </Badge>
          )}
        </span>
        <span className="mt-1 block truncate font-mono text-xs text-muted">{flow}</span>
        <span className="mt-1 flex min-w-0 items-center gap-3 @lg:hidden">
          <LastRun automation={a} className="shrink-0 @md:hidden" />
          {owner && (
            <span className="min-w-0 truncate text-small text-muted" data-testid="automation-owner-inline" title={onBehalf}>
              {mine ? <OwnerAvatar owner={owner} /> : onBehalf}
            </span>
          )}
        </span>
      </span>
      <span className={cn(CELL.owner, 'min-w-0 items-center gap-2 text-sm text-muted')} title={onBehalf}>
        {owner && (
          <>
            <OwnerAvatar owner={owner} />
            {!mine && <span className="truncate">{owner.name}</span>}
          </>
        )}
      </span>
      <span className={cn(CELL.next, 'truncate font-mono text-xs text-muted')}>{nextRunLabel(a)}</span>
      <LastRun automation={a} className={CELL.last} />
    </li>
  );
}
