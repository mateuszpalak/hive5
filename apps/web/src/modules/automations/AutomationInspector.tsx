import { useEffect, type ReactNode } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Filter, Pencil, Play, X, Zap } from 'lucide-react';
import { useSession } from '@/shell';
import { Button, Spinner, cn, toast, type PresenceState } from '@/ui';
import { useOptions, useRunNow, useRuns } from './api';
import { RunDot } from './AutomationList';
import { ACTION_LABEL, FILTER_OPS, RUN_STATUS, RUN_TRIGGER_LABEL, describeAction, describeTrigger, duration, filterToRows, formatDateTime } from './logic';
import type { AutomationDef } from './types';
import { automationsMessages } from './messages';
import { automationsListMessages } from './list.messages';

const { t: tr } = automationsMessages;
const { t } = automationsListMessages;

export function InspectorFrame({ inline, state, onClose, children }: { inline: boolean; state: PresenceState; onClose: () => void; children: ReactNode }) {
  const open = state === 'open';
  useEffect(() => {
    if (inline || !open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"][aria-modal="true"]')) onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [inline, open, onClose]);
  if (inline) {
    return (
      <aside aria-label={t('details')} className="flex h-full w-[380px] shrink-0 flex-col overflow-y-auto border-l border-line bg-panel scrollbar-thin">
        {children}
      </aside>
    );
  }
  return (
    <div inert={!open} className="fixed inset-0 z-40 flex justify-end">
      <div data-state={state} className="absolute inset-0 motion-fade bg-scrim" onClick={onClose} aria-hidden />
      <aside
        aria-label={t('details')}
        data-state={state}
        className="relative flex h-full w-full flex-col overflow-y-auto border-l border-line bg-panel shadow-dialog safe-area-pad scrollbar-thin motion-drawer-right sm:max-w-[400px]"
      >
        {children}
      </aside>
    </div>
  );
}

function Step({ mark, label, last, honey, children }: { mark: ReactNode; label: string; last?: boolean; honey?: boolean; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex w-[22px] shrink-0 flex-col items-center">
        <span className={cn('grid size-[22px] place-items-center rounded-sm text-2xs font-semibold', honey ? 'bg-honey text-on-honey' : 'bg-raised text-ink')} aria-hidden>
          {mark}
        </span>
        {!last && <span className="min-h-3.5 w-px flex-1 bg-line-strong" aria-hidden />}
      </span>
      <span className="min-w-0 flex-1 pb-3.5 leading-snug">
        <span className="block text-xs font-medium text-subtle">{label}</span>
        <span className="mt-0.5 block text-sm break-words text-ink">{children}</span>
      </span>
    </li>
  );
}

export function conditionText(a: AutomationDef): string | null {
  if (a.trigger.kind === 'schedule' || !a.trigger.filter) return null;
  const rows = filterToRows(a.trigger.filter);
  if (!rows) return t('conditionCustom');
  if (rows.length === 0) return null;
  return rows.map((r) => [r.path, FILTER_OPS.find((o) => o.op === r.op)?.label ?? r.op, r.value].filter(Boolean).join(' ')).join(', ');
}

function RecentRuns({ automationId }: { automationId: string }) {
  const runs = useRuns(automationId, 5);
  return (
    <section className="border-t border-line px-[18px] pt-2 pb-4" aria-label={t('recentRuns')}>
      <div className="flex items-center justify-between py-1.5">
        <h3 className="text-xs font-medium text-subtle">{t('recentRuns')}</h3>
        <Link to="/automations/$automationId" params={{ automationId }} className="text-xs text-muted hover:text-ink hover:underline">
          {t('allRuns')}
        </Link>
      </div>
      {runs.isLoading ? (
        <Spinner className="my-3 size-4" />
      ) : (runs.data ?? []).length === 0 ? (
        <p className="py-1 text-sm text-muted">{t('noRuns')}</p>
      ) : (
        <ul>
          {(runs.data ?? []).map((run) => (
            <li key={run.id} className="flex h-[30px] items-center gap-2.5">
              <RunDot status={run.status} />
              <span className="w-[7.5rem] shrink-0 truncate font-mono text-xs text-muted">{formatDateTime(run.startedAt)}</span>
              <span className="min-w-0 flex-1 truncate text-sm">
                {RUN_STATUS[run.status].label}
                <span className="text-muted"> · {RUN_TRIGGER_LABEL[run.triggerKind]}</span>
              </span>
              <span className="shrink-0 font-mono text-xs text-subtle">{duration(run.startedAt, run.finishedAt)}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function AutomationInspector({ automation: a, canEdit, onClose, closable }: { automation: AutomationDef; canEdit: boolean; onClose: () => void; closable: boolean }) {
  const { projects } = useSession();
  const navigate = useNavigate();
  const options = useOptions();
  const runNow = useRunNow();
  const owner = options.data?.members.find((m) => m.id === a.ownerId);
  const lookup = {
    agent: (id: string) => options.data?.agents?.find((x) => x.id === id)?.name,
    workflow: (id: string) => options.data?.workflows?.find((x) => x.id === id)?.name,
    channel: (id: string) => options.data?.channels?.find((x) => x.id === id)?.name,
    project: (id: string) => projects.find((p) => p.id === id)?.name,
  };
  const condition = conditionText(a);
  return (
    <>
      <div className="border-b border-line px-[18px] py-4">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-lg font-semibold break-words">{a.name}</h2>
          {closable && (
            <Button variant="ghost" size="icon-sm" aria-label={t('close')} onClick={onClose}>
              <X className="size-4" />
            </Button>
          )}
        </div>
        <p className="mt-0.5 text-sm text-muted">{owner ? t('payer', { name: owner.name }) : t('payerUnknown')}</p>
        {a.description && <p className="mt-1 text-sm text-muted">{a.description}</p>}
        <div className="mt-3 flex flex-wrap gap-1.5">
          {canEdit && (
            <Button
              icon={<Play className="size-3.5" />}
              loading={runNow.isPending}
              onClick={() =>
                runNow.mutate(
                  { id: a.id },
                  { onSuccess: () => toast.success(tr('startedTheResultWillShow')), onError: (err) => toast.error(tr('couldNotStart'), { description: (err as Error).message }) },
                )
              }
            >
              {tr('runNow')}
            </Button>
          )}
          {canEdit && (
            <Button icon={<Pencil className="size-3.5" />} onClick={() => void navigate({ to: '/automations/$automationId/edit', params: { automationId: a.id } })}>
              {tr('edit')}
            </Button>
          )}
          <Button variant="ghost" icon={<ArrowUpRight className="size-3.5" />} onClick={() => void navigate({ to: '/automations/$automationId', params: { automationId: a.id } })}>
            {t('open')}
          </Button>
        </div>
      </div>
      <ol className="px-[18px] pt-4" aria-label={tr('definition')}>
        <Step mark={<Zap className="size-3" />} label={t('step.trigger')} honey last={!condition && a.actions.length === 0}>
          {describeTrigger(a.trigger, options.data)}
        </Step>
        {condition && (
          <Step mark={<Filter className="size-3" />} label={t('step.condition')} last={a.actions.length === 0}>
            <span className="font-mono text-xs">{condition}</span>
          </Step>
        )}
        {a.actions.map((action, i) => (
          <Step key={i} mark={String(i + 1)} label={`${t('step.action')} · ${ACTION_LABEL[action.kind]}`} last={i === a.actions.length - 1}>
            {describeAction(action, lookup)}
          </Step>
        ))}
      </ol>
      <RecentRuns automationId={a.id} />
    </>
  );
}
