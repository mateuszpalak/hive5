import type { RefObject, UIEvent } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { AgentActivityRow, AgentRunDetails, RunStatus } from '@hive/contracts';
import { useSession } from '@/shell';
import { Avatar, cn, Markdown, Spinner, Tabs } from '@/ui';
import { ActivityView } from '../ActivityView';
import { RunDecisions } from '../agent-decisions';
import { RunNetworkNote } from '../network';
import { RunPlans } from '../plan-first';
import { RunToolRefusals } from '../tool-refusals';
import { RunUsageSummary } from '../UsagePanel';
import { RunSandboxNote, sandboxNotices } from '../RunWhere';
import type { buildTranscript } from '../transcript';
import type { AgentApproval } from '../types';
import { ResultReviewPanel, RunReviewSummary, type useRunPageReview } from '../review/ReviewCards';
import { WorktreePanel } from '../review/WorktreePanel';
import { RunCodeReview } from '../review/CodeReview';
import { runMessages } from '../run.messages';
import { Item } from './transcript-items';
import type { RunView } from './use-run-view';

const { t } = runMessages;

interface RunBodyProps {
  run: AgentRunDetails;
  status: RunStatus;
  active: boolean;
  worktree: boolean | undefined;
  changesPane: boolean;
  restrictions: string[];
  view: RunView;
  changeView: (v: RunView) => void;
  review: ReturnType<typeof useRunPageReview>;
  rows: AgentActivityRow[];
  activityLoading: boolean;
  transcript: ReturnType<typeof buildTranscript>;
  pending: Map<string, AgentApproval>;
  approvalsOnTop: boolean;
  column: string;
  scroller: RefObject<HTMLDivElement | null>;
  onScroll: (e: UIEvent<HTMLDivElement>) => void;
}

export function RunBody(props: RunBodyProps) {
  const { run, status, active, worktree, changesPane, restrictions, view, changeView, review, rows, activityLoading, transcript, pending, approvalsOnTop, column, scroller, onScroll } = props;
  const { user } = useSession();
  const lastTextKey = transcript.items.findLast((i) => i.kind === 'text')?.key ?? null;
  const showReview = view === 'review' && review !== null;
  const changesTab = worktree === true && !changesPane;
  const showChanges = view === 'changes' && changesTab;
  const wideView = showReview || showChanges;
  return (
    <div ref={scroller} className="flex-1 overflow-x-hidden overflow-y-auto" onScroll={onScroll}>
      <div className={cn(column, 'space-y-3 pt-4 pb-4 sm:pb-6')}>
        {restrictions.length > 0 && (
          <p className="card-quiet flex items-start gap-2 px-3 py-2 text-xs text-muted">
            <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
            <span>{t('page.restricted', { restrictions: restrictions.join('; ') })}</span>
          </p>
        )}
        <RunNetworkNote network={run.network} unattended={run.context['runnerStart'] === 'unattended'} />
        <RunSandboxNote run={run} notices={sandboxNotices(transcript.items.flatMap((i) => (i.kind === 'thinking' ? [i.text] : [])))} />
        <RunUsageSummary runId={run.id} />
        <RunPlans runId={run.id} planFirst={run.planPhase != null} />
        <RunToolRefusals runId={run.id} runActive={active} />
        {!wideView && <RunDecisions runId={run.id} />}
        {!wideView && <RunCodeReview run={{ ...run, status }} />}
        {review && !wideView && <RunReviewSummary review={review} onOpen={() => changeView('review')} />}
        <Tabs<RunView>
          variant="underline"
          items={[
            { id: 'activity', label: t('view.activity') },
            { id: 'raw', label: t('view.raw') },
            ...(review ? [{ id: 'review' as const, label: t('view.review') }] : []),
            ...(changesTab ? [{ id: 'changes' as const, label: t('view.changes') }] : []),
          ]}
          value={(view === 'review' && !review) || (view === 'changes' && !changesTab) ? 'activity' : view}
          onChange={changeView}
        />
        {showReview && <ResultReviewPanel review={review} />}
        {showChanges && <WorktreePanel run={{ ...run, status }} mode="unified" />}
        <div className={cn('flex items-start gap-3', wideView && 'hidden')}>
          <Avatar name={run.actingUserId === user.id ? user.name : t('user')} src={run.actingUserId === user.id ? user.avatarUrl : null} size="sm" />
          <div className="min-w-0 flex-1 rounded-xl bg-fill px-4 py-3">
            <Markdown>{run.prompt}</Markdown>
          </div>
        </div>
        <div className={cn('space-y-3', wideView && 'hidden')}>
          {view !== 'raw' ? (
            <>
              <ActivityView rows={rows} loading={activityLoading} />
              {transcript.items
                .filter((item) => (item.kind === 'text' && (item.streaming || item.key === lastTextKey)) || (item.kind === 'approval' && pending.has(item.requestId)) || item.kind === 'done')
                .map((item) => (
                  <Item key={item.key} item={item} pending={pending} approvalsOnTop={approvalsOnTop} />
                ))}
            </>
          ) : (
            transcript.items.map((item) => <Item key={item.key} item={item} pending={pending} approvalsOnTop={approvalsOnTop} />)
          )}
          {active && !transcript.items.some((i) => i.kind === 'text' && i.streaming) && (
            <p className="flex items-center gap-2 text-sm text-muted">
              <Spinner className="size-4" />
              {status === 'blocked' ? t('page.waitingDecision') : status === 'queued' ? t('page.queued') : t('page.working')}
            </p>
          )}
          {run.error && !active && !transcript.items.some((i) => i.kind === 'error') && <Item item={{ kind: 'error', key: 'run-error', message: run.error }} pending={pending} />}
        </div>
      </div>
    </div>
  );
}
