import { formatDateParts } from '@/shell';
import { Avatar, Badge, ListRow, Switch, cn, toast } from '@/ui';
import { useSaveAutomation } from './api';
import { RunStatusBadge, TriggerIcon } from './components';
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

const NEEDS_ATTENTION: ReadonlySet<RunStatus> = new Set(['failed', 'blocked', 'waiting', 'running']);

function AutomationState({ automation: a }: { automation: AutomationDef }) {
  const lastRun = a.lastRunAt ? t('lastRunWhen', { when: timeAgo(a.lastRunAt) }) : undefined;
  if (a.lastStatus && NEEDS_ATTENTION.has(a.lastStatus)) {
    return (
      <span title={lastRun}>
        <RunStatusBadge status={a.lastStatus} />
      </span>
    );
  }
  if (a.enabled && a.nextRunAt) return <span title={lastRun}>{t('nextRunWhen', { when: formatDateParts(a.nextRunAt, { weekday: 'short', hour: '2-digit', minute: '2-digit' }) })}</span>;
  return <span>{lastRun ?? t('notRun')}</span>;
}

function EnabledSwitch({ automation: a }: { automation: AutomationDef }) {
  const save = useSaveAutomation();
  return (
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
  );
}

export function AutomationRow({ automation: a, flow, projectName, owner, mine, canEdit, selected, onSelect }: AutomationRowProps) {
  const onBehalf = owner && tr('runsOnBehalfOf2', { ownerName: owner.name });
  return (
    <ListRow
      onClick={() => onSelect?.()}
      label={t('select', { name: a.name })}
      {...(selected ? { selected } : {})}
      leading={<TriggerIcon kind={a.trigger.kind} />}
      title={<span className={a.enabled ? 'text-ink' : 'text-muted'}>{a.name}</span>}
      titleExtra={
        <>
          {projectName && <Badge className="max-sm:hidden">{projectName}</Badge>}
          {a.catalogSlug && <Badge className="max-sm:hidden">Marketplace</Badge>}
          {a.catalogSlug && (a.configMissing?.length ?? 0) > 0 && <Badge tone="warning">{tr('needsSetup')}</Badge>}
        </>
      }
      description={<span title={flow}>{flow}</span>}
      meta={
        <>
          <AutomationState automation={a} />
          {owner && (
            <span className="flex min-w-0 items-center gap-1.5" title={onBehalf} data-testid="automation-owner">
              <OwnerAvatar owner={owner} />
              {!mine && <span className="max-w-60 truncate">{onBehalf}</span>}
            </span>
          )}
        </>
      }
      metaBelowOnPhone
      actionsVisible
      actions={canEdit ? <EnabledSwitch automation={a} /> : <Badge tone={a.enabled ? 'success' : 'idle'}>{a.enabled ? tr('on') : tr('off')}</Badge>}
    />
  );
}
