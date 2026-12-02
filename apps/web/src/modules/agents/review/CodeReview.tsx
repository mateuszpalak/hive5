import { useEffect, useMemo, useRef } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, SearchCheck } from 'lucide-react';
import { reviewViewOfRun, type AgentRunDetails, type ResultVersion } from '@hive/contracts';
import { ModelChip, modelLabel, ReviewFindingsPanel, reviewFindingsMessages, ReviewModelsLine, useProviderNames, type AgentReplySlotProps } from '@/shell';
import { Badge } from '@/ui';
import { useWorkSummary } from '../api';
import { reviewMessages } from './messages';

const { t } = reviewMessages;
const rf = reviewFindingsMessages.t;

const linkClass = 'inline-flex min-h-control-sm items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline pointer-coarse:min-h-control-md';

/**
 * PLQ-542 (D28, D52): which model wrote a result version and which models reviewed it. A review
 * run started by a workflow step links to that workflow run (the merged findings live there).
 */
export function VersionModels({ version }: { version: ResultVersion }) {
  const names = useProviderNames();
  if (version.author === undefined && version.reviewers === undefined) return null;
  const reviewers = version.reviewers ?? [];
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-muted" data-testid="version-models">
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span>{t('models.code')}:</span>
        {version.author ? <ModelChip provider={version.author.provider} model={version.author.model} names={names} /> : <span className="italic">{rf('models.unknown')}</span>}
      </span>
      <span className="inline-flex flex-wrap items-center gap-1.5">
        <span>{t('models.review')}:</span>
        {reviewers.length === 0 && <span className="italic">{t('models.none')}</span>}
        {reviewers.map((r) => {
          const label = modelLabel(r.provider, r.model, names);
          const state = ['queued', 'running', 'blocked', 'waiting_for_runner'].includes(r.status) ? t('models.active') : r.status === 'succeeded' ? null : t('models.failed');
          const chip = (
            <>
              <ModelChip provider={r.provider} model={r.model} names={names} />
              {state && <span>({state})</span>}
            </>
          );
          return r.workflowRunId ? (
            <Link key={r.runId} to="/workflows/runs/$runId" params={{ runId: r.workflowRunId }} className={linkClass} aria-label={t('models.openRun', { model: label })}>
              {chip}
            </Link>
          ) : (
            <Link key={r.runId} to="/agents/runs/$runId" params={{ runId: r.runId }} className={linkClass} aria-label={t('models.openRun', { model: label })}>
              {chip}
            </Link>
          );
        })}
      </span>
    </div>
  );
}

/**
 * PLQ-542: the code review of one agent run (chat, automation or one reviewer of a workflow step)
 * on its run page. A reviewer of a multi-model step links to the merged list on the workflow run.
 */
export function RunCodeReview({ run }: { run: AgentRunDetails }) {
  const { id, status, provider, model, context, result } = run;
  const review = useMemo(() => (status === 'succeeded' ? reviewViewOfRun({ id, provider, model, context, result }) : null), [id, status, provider, model, context, result]);
  if (!review) return null;
  const workflowRunId = typeof run.context.workflowRunId === 'string' ? run.context.workflowRunId : null;
  const nodeId = typeof run.context.workflowNodeId === 'string' ? run.context.workflowNodeId : undefined;
  const multi = (run.context.otherReviewers?.length ?? 0) > 0 || /#r\d+$/.test(String((run.context as Record<string, unknown>)['idempotencyKey'] ?? ''));
  return <RunCodeReviewView review={review} workflowRunId={workflowRunId} nodeId={nodeId} multi={multi} />;
}

function RunCodeReviewView({
  review,
  workflowRunId,
  nodeId,
  multi,
}: {
  review: NonNullable<ReturnType<typeof reviewViewOfRun>>;
  workflowRunId: string | null;
  nodeId: string | undefined;
  multi: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const names = useProviderNames();
  // "Open the findings" from a chat card links to #uwagi: bring the panel into view once it is there
  useEffect(() => {
    if (window.location.hash === '#uwagi') ref.current?.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <div className="scroll-mt-4 space-y-1.5" id="uwagi" ref={ref}>
      <ReviewFindingsPanel review={review} names={names} runLinks={false} />
      {workflowRunId && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          {multi && <span>{t('codeReview.partOfMulti')}</span>}
          <Link to="/workflows/runs/$runId" params={{ runId: workflowRunId }} search={nodeId ? ({ gate: nodeId } as never) : undefined} className={linkClass}>
            {multi ? t('codeReview.openMerged') : t('codeReview.openFindings')}
            <ArrowUpRight className="size-3.5" aria-hidden />
          </Link>
        </p>
      )}
    </div>
  );
}

/**
 * Slot `chat.agent-reply` (PLQ-542): an agent's reply that is a code review gets a line with the
 * reviewer and author models and the findings count, linking to the findings on the run page.
 * Reads the batched work summary (no extra request per reply).
 */
export function ChatCodeReviewCard({ runId, streaming }: AgentReplySlotProps) {
  const summary = useWorkSummary(runId).data ?? null;
  const names = useProviderNames();
  const review = summary?.review ?? null;
  if (!runId || streaming || !review) return null;
  return (
    <div className="mt-1 flex max-w-2xl flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs" data-testid="chat-code-review">
      <SearchCheck className="size-4 shrink-0 text-muted" aria-hidden />
      <span className="font-medium text-fg">{rf('title')}</span>
      {review.verdict && <Badge tone={review.verdict === 'approve' ? 'success' : 'warning'}>{rf(`verdict.${review.verdict}`)}</Badge>}
      {review.securityRisk && <Badge tone="danger">{rf('securityRisk')}</Badge>}
      <span className="text-muted">{rf('findings', { count: review.findings })}</span>
      {review.blockers > 0 && <Badge tone="danger">{`${rf('severity.blocker')} · ${review.blockers}`}</Badge>}
      {review.majors > 0 && <Badge tone="warning">{`${rf('severity.major')} · ${review.majors}`}</Badge>}
      <ReviewModelsLine className="basis-full" authors={review.authors} reviewers={[{ provider: review.provider, model: review.model, status: 'succeeded' }]} names={names} />
      <Link to="/agents/runs/$runId" params={{ runId }} hash="uwagi" className={linkClass}>
        {t('codeReview.openFindings')}
        <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}
