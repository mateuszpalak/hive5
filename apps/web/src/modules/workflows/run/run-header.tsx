import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { cn } from '@/ui';
import { STEP_STATUS_META } from '../meta';
import { workflowsMessages } from '../messages';
import type { RunDetail, RunStep } from '../types';

const { t: tr } = workflowsMessages;

const SETTINGS_LINKS: { pattern: RegExp; tab: string }[] = [{ pattern: /Settings\s*→\s*AI accounts|Ustawieni(?:ach|a)\s*→\s*Konta AI/, tab: 'ai-accounts' }];

export function withSettingsLinks(text: string): ReactNode {
  for (const l of SETTINGS_LINKS) {
    const m = l.pattern.exec(text);
    if (!m) continue;
    return (
      <>
        {text.slice(0, m.index)}
        <Link to="/settings" search={{ tab: l.tab } as never} className="font-medium underline underline-offset-2 hover:no-underline">
          {m[0]}
        </Link>
        {withSettingsLinks(text.slice(m.index + m[0].length))}
      </>
    );
  }
  return text;
}

export function RevisionLinks({ run, graph }: { run: RunDetail['run']; graph: RunDetail['graph'] }) {
  const of = run.revisionOf ?? null;
  const revisions = run.revisions ?? [];
  if (!of && !revisions.length) return null;
  const label = (nodeId: string) => graph.nodes.find((n) => n.id === nodeId)?.label || nodeId;
  const link = 'font-medium text-fg underline underline-offset-2 hover:no-underline';
  return (
    <div className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted" data-testid="revision-links">
      {of && (
        <span>
          <Link to="/workflows/runs/$runId" params={{ runId: of.runId }} className={link}>
            {tr('revision.of', { run: `#${of.runId.slice(0, 8)}` })}
          </Link>{' '}
          {tr('revision.from', { step: label(of.nodeId) })}
        </span>
      )}
      {revisions.map((r) => (
        <span key={r.id}>
          <Link to="/workflows/runs/$runId" params={{ runId: r.id }} className={link}>
            {tr('revision.in', { run: `#${r.id.slice(0, 8)}` })}
          </Link>{' '}
          {tr('revision.from', { step: label(r.nodeId) })}
        </span>
      ))}
    </div>
  );
}

export const LEGEND_STATUSES: RunStep['status'][] = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'];

export function Legend() {
  return (
    <div
      aria-label={tr('statusLegend')}
      className="flex shrink-0 gap-x-3 overflow-x-auto border-t border-line px-4 py-1.5 text-xs whitespace-nowrap text-subtle scrollbar-thin sm:flex-wrap sm:gap-y-1 sm:overflow-visible"
    >
      {LEGEND_STATUSES.map((s) => {
        const m = STEP_STATUS_META[s];
        return (
          <span key={s} className="inline-flex items-center gap-1.5">
            <span className={cn('size-1.5 rounded-full motion-reduce:animate-none', m.dot)} aria-hidden />
            {m.label}
          </span>
        );
      })}
    </div>
  );
}
