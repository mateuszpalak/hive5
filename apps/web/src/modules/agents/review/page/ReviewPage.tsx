import { useMemo, useState, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import type { AgentRunDetails, DiffComment, Id, ResultReview, ReviewBrief } from '@hive/contracts';
import { ModuleSlot, useBreadcrumbTail, useSession } from '@/shell';
import { Badge, Button, Disclosure, ErrorState, Markdown, Skeleton, type BadgeTone } from '@/ui';
import { useRun } from '../../api';
import { runTitle } from '../../format';
import { useReviewDiff } from '../api';
import { VersionModels } from '../CodeReview';
import { useDiffComments, type CommentScope } from '../comments-api';
import { CommentableDiff, CommentCard, PageFileList } from '../DiffComments';
import { fileAnchor, filesLabel } from '../diff-rows';
import { reviewMessages } from '../messages';
import { useDiffMode } from '../use-diff-mode';
import { useReview, useReviewBrief } from './brief-api';
import { KeyChanges, type ReviewActions } from './KeyChanges';
import { reviewPageMessages } from './page.messages';
import { ReviewFooter } from './ReviewFooter';

const { t } = reviewPageMessages;

const linkClass = 'font-medium text-link underline-offset-2 hover:underline';

export function ReviewPage() {
  const { reviewId } = useParams({ strict: false }) as { reviewId: Id };
  const review = useReview(reviewId);
  if (review.isPending)
    return (
      <div className="mx-auto w-full max-w-5xl space-y-4 p-6">
        <Skeleton className="h-10 w-1/2" />
        <Skeleton className="h-24" />
      </div>
    );
  if (review.isError) return <ErrorState title={t('notFound')} error={review.error} onRetry={() => void review.refetch()} />;
  return <LoadedReview key={reviewId} review={review.data} />;
}

function useReviewRuns(review: ResultReview): { first: AgentRunDetails | undefined; latest: AgentRunDetails | undefined } {
  const latestId = review.versions.at(-1)?.runId ?? '';
  const first = useRun(review.versions[0]?.runId ?? latestId);
  const latest = useRun(latestId);
  return { first: first.data?.run, latest: latest.data?.run };
}

const workflowRunOf = (run: AgentRunDetails | undefined): Id | null => (typeof run?.context.workflowRunId === 'string' ? run.context.workflowRunId : null);

function LoadedReview({ review }: { review: ResultReview }) {
  const { user } = useSession();
  const { first, latest } = useReviewRuns(review);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const brief = useReviewBrief(review.id, review.latestVersion);
  const scope = useMemo<CommentScope>(() => ({ kind: 'review', reviewId: review.id }), [review.id]);
  const comments = useDiffComments(scope).data ?? [];
  const title = first ? runTitle(first) : t('untitled', { agent: review.agentName });
  const workflowRunId = workflowRunOf(latest) ?? workflowRunOf(first);
  useBreadcrumbTail(title);
  const readOnly = review.merge ? reviewMessages.t('panel.mergedNoComments') : review.canDecide ? null : reviewMessages.t('panel.humanComments');
  const actions: ReviewActions = { scope, comments, readOnly, onOpenFile: setOpenFile };
  const drafts = comments.filter((c) => c.state === 'draft' && c.author.id === user.id);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl space-y-6 px-4 py-5 sm:px-6">
          <Header review={review} title={title} />
          {openFile !== null ? (
            <AllCode review={review} actions={actions} startAt={openFile} onBack={() => setOpenFile(null)} />
          ) : (
            <>
              <Verdict review={review} brief={brief.data} workflowRunId={workflowRunId} />
              {brief.isPending && <Skeleton className="h-40" />}
              {brief.isError && <ErrorState title={reviewMessages.t('loadFailed')} error={brief.error} onRetry={() => void brief.refetch()} />}
              <WhatYouAskedFor review={review} comments={comments} scope={scope} />
              {latest && <ModuleSlot name="agents.run.environment" props={{ runId: latest.id, active: false, place: 'bar' }} />}
              {brief.data && <KeyChanges brief={brief.data} actions={actions} />}
              {workflowRunId && <ModuleSlot name="agents.review.evidence" props={{ workflowRunId }} />}
              <AgentWords run={latest} />
              <SecondOpinion review={review} />
              {brief.data && <Rest brief={brief.data} onOpenFile={setOpenFile} />}
            </>
          )}
        </div>
      </div>
      <ReviewFooter review={review} brief={brief.data} drafts={drafts} inWorkflow={workflowRunId !== null} />
    </div>
  );
}

function Header({ review, title }: { review: ResultReview; title: string }) {
  const latest = review.versions.at(-1);
  return (
    <header className="space-y-1">
      <Link to={'/review' as never} className="inline-flex min-h-control-sm items-center gap-1.5 text-sm text-muted hover:text-ink pointer-coarse:min-h-touch">
        <ArrowLeft className="size-4" aria-hidden /> {t('back')}
      </Link>
      <h1 className="text-xl text-balance sm:text-2xl">{title}</h1>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted">
        <span>{review.agentName}</span>
        <span>{t('version', { version: review.latestVersion })}</span>
        {latest && (
          <span>
            {filesLabel(latest.files.length)} <span className="text-done">+{latest.additions}</span> <span className="text-danger">−{latest.deletions}</span>
          </span>
        )}
        {latest && (
          <Link to="/agents/runs/$runId" params={{ runId: latest.runId }} className={linkClass}>
            {t('run')}
          </Link>
        )}
        {review.taskId && (
          <Link to={`/tasks/${review.taskId}` as never} className={linkClass}>
            {t('task')}
          </Link>
        )}
      </p>
    </header>
  );
}

interface VerdictText {
  title: string;
  tone: BadgeTone;
  why: ReactNode;
}

function verdictOf(review: ResultReview, brief: ReviewBrief | undefined): VerdictText | null {
  if (review.merge) return { title: t('verdict.merged', { branch: review.merge.branch }), tone: 'success', why: null };
  if (review.status === 'revising') return { title: t('verdict.revising'), tone: 'info', why: t('verdict.revisingWhy') };
  if (review.status === 'accepted') return { title: t('verdict.accepted'), tone: 'success', why: t('verdict.acceptedWhy', { name: review.acceptedBy?.name ?? reviewMessages.t('someone') }) };
  if (!brief) return null;
  if (brief.keyChanges.length === 0) return { title: t('verdict.none'), tone: 'neutral', why: t('verdict.noneWhy') };
  const open = brief.keyChanges.filter((k) => !k.checked);
  if (open.length === 0) return { title: t('verdict.checked'), tone: 'success', why: null };
  const reasons = [...new Set(open.flatMap((k) => k.reasons))].map((reason) => t(`reason.${reason}`));
  return { title: t('verdict.keys', { count: open.length }), tone: 'waiting', why: reasons.join(', ') };
}

function Verdict({ review, brief, workflowRunId }: { review: ResultReview; brief: ReviewBrief | undefined; workflowRunId: Id | null }) {
  const verdict = verdictOf(review, brief);
  if (!verdict) return null;
  return (
    <section role="status" className="space-y-1.5 rounded-xl border border-line-strong p-4" data-testid="review-verdict">
      <Badge tone={verdict.tone}>{verdict.title}</Badge>
      {verdict.why && <p className="text-sm">{verdict.why}</p>}
      {brief?.truncated && <p className="text-sm text-muted">{t('verdict.truncated')}</p>}
      {workflowRunId ? (
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
          {t('verdict.workflow')}
          <Link to="/workflows/runs/$runId" params={{ runId: workflowRunId }} className={linkClass}>
            {t('verdict.openWorkflow')}
          </Link>
        </p>
      ) : (
        !review.canAccept && !review.merge && <p className="text-sm text-muted">{t('verdict.others')}</p>
      )}
    </section>
  );
}

function WhatYouAskedFor({ review, comments, scope }: { review: ResultReview; comments: readonly DiffComment[]; scope: CommentScope }) {
  const latest = review.versions.at(-1);
  const sent = comments.filter((c) => c.state === 'sent' && c.version === review.latestVersion - 1);
  if (!latest || review.latestVersion < 2 || (!latest.feedback && sent.length === 0)) return null;
  return (
    <section aria-label={t('since.title')} className="space-y-3">
      <div>
        <h2 className="text-base font-semibold">{t('since.title')}</h2>
        {sent.length > 0 && <p className="text-sm text-muted">{t('since.note')}</p>}
      </div>
      {sent.length === 0 && <blockquote className="rounded-xl border border-line px-4 py-3 text-sm whitespace-pre-wrap">{latest.feedback}</blockquote>}
      <ul className="space-y-2">
        {sent.map((c) => (
          <li key={c.id} className="space-y-1.5">
            <p className="text-sm font-medium">{t(c.outdated ? 'since.changed' : 'since.same')}</p>
            <CommentCard comment={c} scope={scope} showVersion />
          </li>
        ))}
      </ul>
    </section>
  );
}

function AgentWords({ run }: { run: AgentRunDetails | undefined }) {
  if (!run) return null;
  return (
    <Disclosure title={t('says.title')} summary={t('says.hint')}>
      {run.result ? <Markdown>{run.result}</Markdown> : <p className="text-sm text-muted">{t('says.none')}</p>}
    </Disclosure>
  );
}

function SecondOpinion({ review }: { review: ResultReview }) {
  const latest = review.versions.at(-1);
  if (!latest) return null;
  return (
    <section aria-label={t('opinion.title')} className="space-y-1.5">
      <h2 className="text-sm font-semibold">{t('opinion.title')}</h2>
      {latest.reviewers?.length ? <VersionModels version={latest} /> : <p className="text-sm text-muted">{t('opinion.none')}</p>}
    </section>
  );
}

function Rest({ brief, onOpenFile }: { brief: ReviewBrief; onOpenFile: (path: string) => void }) {
  const changed = new Set(brief.changedSince);
  return (
    <section aria-label={t('rest.title')} className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-base font-semibold">{t('rest.title')}</h2>
        <Button size="sm" variant="outline" onClick={() => onOpenFile('')}>
          {t('rest.openAll')}
        </Button>
      </div>
      {brief.routine.map(({ group, paths }) => (
        <Disclosure key={group} title={t(`rest.group.${group}`)} trailing={<span className="text-sm text-muted">{filesLabel(paths.length)}</span>}>
          <ul className="divide-y divide-line rounded-xl border border-line">
            {paths.map((path) => (
              <li key={path}>
                <button
                  type="button"
                  onClick={() => onOpenFile(path)}
                  className="flex min-h-control-md w-full flex-wrap items-center gap-x-3 px-3 py-1.5 text-left text-small hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-touch"
                >
                  <span className="min-w-0 flex-1 font-mono break-all">{path}</span>
                  {brief.since !== null && changed.has(path) && <span className="text-xs text-muted">{t('rest.changed', { version: brief.since })}</span>}
                </button>
              </li>
            ))}
          </ul>
        </Disclosure>
      ))}
    </section>
  );
}

function AllCode({ review, actions, startAt, onBack }: { review: ResultReview; actions: ReviewActions; startAt: string; onBack: () => void }) {
  const diff = useReviewDiff(review.id, review.latestVersion, null);
  const { mode, picker } = useDiffMode();
  const showStart = (node: HTMLElement | null) => {
    if (node && startAt) document.getElementById(fileAnchor(startAt))?.scrollIntoView({ block: 'start' });
  };
  return (
    <section aria-label={t('code.title')} className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          {t('code.back')}
        </Button>
        {picker && <span className="ml-auto">{picker}</span>}
      </div>
      {diff.isPending && <Skeleton className="h-64" />}
      {diff.isError && <ErrorState title={reviewMessages.t('loadFailed')} error={diff.error} onRetry={() => void diff.refetch()} />}
      {diff.data && (
        <div ref={showStart} className="grid gap-4 lg:grid-cols-[minmax(12rem,17rem)_minmax(0,1fr)]">
          <PageFileList files={diff.data.files} truncated={diff.data.truncated} note={reviewMessages.t('panel.againstStart')} />
          <CommentableDiff
            files={diff.data.files}
            mode={mode}
            scope={actions.scope}
            version={review.latestVersion}
            comments={actions.comments.filter((c) => c.version === review.latestVersion)}
            readOnly={actions.readOnly}
          />
        </div>
      )}
    </section>
  );
}
