import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { Badge, cn, PageHeader } from '@/ui';
import { AUTHORITY_TEXT, provenanceView } from '../gate-logic';
import { STEP_STATUS_META } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail, RunStep } from '../types';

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

export function RunHeader({ back, title, actions, children }: { back: ReactNode; title: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <>
      <PageHeader width="full" back={back} title={title} actions={actions} className="[&>div]:pb-2 sm:[&>div]:pb-2" />
      {children && <div className="w-full shrink-0 space-y-1.5 px-4 pb-3 sm:px-6">{children}</div>}
    </>
  );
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

export function ProvenanceInline({ run, catalog }: { run: RunDetail['run']; catalog: Catalog | undefined }) {
  const p = run.provenance;
  const actor = p?.actorId ? (catalog?.members.find((m) => m.id === p.actorId)?.name ?? catalog?.agents.find((a) => a.id === p.actorId)?.name) : undefined;
  const v = provenanceView(p, { actor });
  return (
    <span className="inline-flex items-center gap-1" title={v.trusted ? AUTHORITY_TEXT.trusted : AUTHORITY_TEXT.untrusted}>
      {tr('cause', { cause: v.label })}
      {v.detail ? ` (${v.detail})` : ''}
      {!v.trusted && (
        <Badge tone="warning" className="ml-1">
          {tr('withoutOwnerPermissions')}
        </Badge>
      )}
    </span>
  );
}

export const LEGEND_STATUSES: RunStep['status'][] = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'];

export function Legend() {
  return (
    <div
      aria-label={tr('statusLegend')}
      className="flex shrink-0 gap-x-3 overflow-x-auto border-b border-border-faint px-4 py-1.5 text-[11px] whitespace-nowrap text-muted scrollbar-thin sm:flex-wrap sm:gap-y-1 sm:overflow-visible"
    >
      {LEGEND_STATUSES.map((s) => {
        const m = STEP_STATUS_META[s];
        const StatusIcon = m.icon;
        return (
          <span key={s} className="inline-flex items-center gap-1">
            <StatusIcon className={cn('size-3.5', m.text)} aria-hidden />
            {m.label}
          </span>
        );
      })}
    </div>
  );
}
