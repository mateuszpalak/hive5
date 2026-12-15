import { useState } from 'react';
import { Link, useRouterState } from '@tanstack/react-router';
import { SidebarAddButton } from '@/shell';
import { cn, type BadgeTone } from '@/ui';
import { useRuns } from './api';
import { PanelStepPalette } from './editor/StepPalette';
import { usePaletteTarget } from './editor/palette-target';
import { formatDateTime, relativeTime, RUN_STATUS_META } from './meta';
import { NewWorkflowDialog } from './NewWorkflowDialog';
import { workflowsMessages } from './messages';
import { workflowsPanelMessages } from './panel.messages';

const { t } = workflowsMessages;

const RECENT_RUNS = 8;

const DOT: Partial<Record<BadgeTone, string>> = { info: 'bg-working', waiting: 'bg-honey', success: 'bg-done', danger: 'bg-danger' };

export function NewWorkflowAction() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <SidebarAddButton label={t('newWorkflow')} onClick={() => setOpen(true)} />
      <NewWorkflowDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

function useOpenRunId(): string | null {
  return useRouterState({ select: (s) => /^\/workflows\/runs\/([^/]+)/.exec(s.location.pathname)?.[1] ?? null });
}

function RecentRuns({ openId }: { openId: string }) {
  const runs = useRuns({ limit: RECENT_RUNS }).data;
  if (!runs?.length) return null;
  return (
    <section aria-label={workflowsPanelMessages.t('recentRuns')}>
      <h3 className="px-2 pb-1 text-xs font-medium text-subtle">{workflowsPanelMessages.t('recentRuns')}</h3>
      <ul className="space-y-px">
        {runs.map((run) => {
          const status = RUN_STATUS_META[run.status];
          const active = run.id === openId;
          return (
            <li key={run.id}>
              <Link
                to="/workflows/runs/$runId"
                params={{ runId: run.id }}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-9 items-center gap-2 rounded-sm px-2 py-1 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch',
                  active ? 'bg-selected text-ink' : 'text-muted hover:bg-selected hover:text-ink',
                )}
              >
                <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', DOT[status.tone] ?? 'bg-idle')} />
                <span className="flex min-w-0 flex-1 flex-col leading-tight">
                  <span className={cn('truncate', active && 'font-medium')}>{run.workflowName}</span>
                  <span className="truncate text-xs text-subtle">{status.label}</span>
                </span>
                <span className="shrink-0 font-mono text-2xs text-subtle" title={formatDateTime(run.startedAt)}>
                  {relativeTime(run.startedAt)}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export function WorkflowsPanelBlock() {
  const openId = useOpenRunId();
  const palette = usePaletteTarget();
  if (palette) return <PanelStepPalette decideSupported={palette.decideSupported} onAdd={palette.onAdd} />;
  return openId ? <RecentRuns openId={openId} /> : null;
}
