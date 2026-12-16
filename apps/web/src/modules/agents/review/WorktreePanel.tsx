import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { FolderGit2, RefreshCw } from 'lucide-react';
import type { AgentRunContext, Id, RunStatus } from '@hive/contracts';
import { useSession, type ComposerTarget } from '@/shell';
import { Button, cn, Spinner, toast } from '@/ui';
import { clockTime } from '../format';
import { useDiffComments, useRunWorktree, useSendRunComments, type CommentScope } from './comments-api';
import { AgentComposer, ChatComposerBridge, CommentableDiff, DiffFileList } from './DiffComments';
import type { DiffMode } from './ResultDiffView';
import { reviewMessages } from './messages';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t } = reviewMessages;

const ACTIVE: readonly RunStatus[] = ['queued', 'running', 'blocked', 'waiting_for_runner'];

const baseNote = (base: 'review' | 'turn' | 'head') => t(`wt.base.${base}`);

export interface WorktreeRun {
  id: Id;
  status: RunStatus;
  actingUserId: Id;
  runner: string;
  runtime?: string | null;
  context: AgentRunContext;
}

export function chatTargetOf(context: AgentRunContext): ComposerTarget | null {
  const channelId = context['channelId'];
  if (typeof context['chatMessageId'] !== 'string' || typeof channelId !== 'string') return null;
  const threadId = typeof context['threadId'] === 'string' ? context['threadId'] : null;
  const conversationId = typeof context['conversationId'] === 'string' ? context['conversationId'] : null;
  return { channelId, threadId, conversationId };
}

export const runTakesSteers = (run: Pick<WorktreeRun, 'runner' | 'runtime'>) => run.runner.startsWith('device:') || run.runtime === 'core';

export function WorktreePanel({ run, mode, stacked = false, className }: { run: WorktreeRun; mode: DiffMode; stacked?: boolean; className?: string }) {
  const active = ACTIVE.includes(run.status);
  const worktree = useRunWorktree(run.id, { live: active });
  const scope: CommentScope = { kind: 'run', runId: run.id };
  const comments = useDiffComments(scope);
  const send = useSendRunComments(run.id);
  const { user } = useSession();
  const navigate = useNavigate();
  const headingId = useId();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const chat = chatTargetOf(run.context);
  const all = comments.data ?? [];
  const drafts = all.filter((c) => c.state === 'draft' && c.author.id === user.id);
  const data = worktree.data;
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) {
      void worktree.refetch();
      void comments.refetch();
    }
    wasActive.current = active;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch is stable; only the transition matters
  }, [active]);

  const blocked = active ? (run.actingUserId !== user.id ? t('wt.otherPerson') : runTakesSteers(run) ? null : t('wt.noSteer')) : null;
  const hint = active ? t('wt.hintSteer') : data?.reviewId && data.latestVersion ? t('wt.hintRevise', { version: data.latestVersion }) : t('wt.hintTurn');

  const openChat = (target: ComposerTarget) => {
    const q = new URLSearchParams();
    if (target.conversationId && !target.threadId) q.set('c', target.conversationId);
    if (target.threadId) q.set('thread', target.threadId);
    const search = q.toString();
    void navigate({ to: `/chat/${target.channelId}${search ? `?${search}` : ''}` });
  };

  return (
    <section aria-labelledby={headingId} className={cn('space-y-3', className)} data-testid="worktree-panel">
      <div className="flex flex-wrap items-center gap-2">
        <FolderGit2 className="size-4 text-muted" aria-hidden />
        <h3 id={headingId} className="text-base font-semibold">
          {t('wt.title')}
        </h3>
        {active && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <Spinner className="size-3.5" /> {t('wt.live')}
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 text-xs text-muted">
          {data && <span className="tabular-nums">{t('wt.checked', { time: clockTime(data.checkedAt) })}</span>}
          <Button variant="ghost" size="icon-sm" aria-label={t('wt.refresh')} loading={worktree.isFetching} onClick={() => void worktree.refetch()}>
            <RefreshCw className="size-4" />
          </Button>
        </span>
      </div>

      {worktree.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> {t('loadingChanges')}
        </p>
      ) : worktree.isError || !data ? (
        <p role="alert" className="text-sm text-danger">
          {optionalErrorMessage(worktree.error) ?? t('loadFailed')}
        </p>
      ) : !data.available ? (
        <p className="rounded-lg border border-border bg-surface px-3 py-2 text-sm text-muted">{data.reason}</p>
      ) : (
        <>
          {chat ? (
            <ChatComposerBridge drafts={drafts} target={chat} onOpen={() => openChat(chat)} />
          ) : (
            <AgentComposer
              drafts={drafts}
              scope={scope}
              label={t('wt.message')}
              placeholder={active ? t('wt.steerPlaceholder') : t('wt.turnPlaceholder')}
              hint={hint}
              blocked={blocked}
              sendLabel={t('wt.send')}
              sending={send.isPending}
              onSend={(text, commentIds) =>
                send
                  .mutateAsync({ text, commentIds, requestId })
                  .then((r) => {
                    setRequestId(crypto.randomUUID());
                    toast.success(r.mode === 'steer' ? t('wt.steered') : t('wt.turnSent'));
                    if (r.mode === 'turn' && r.runId !== run.id) void navigate({ to: '/agents/runs/$runId', params: { runId: r.runId } });
                  })
                  .catch((err: unknown) => {
                    toast.error(t('wt.sendFailed'), { description: errorMessage(err) });
                    throw err;
                  })
              }
            />
          )}
          {data.files.length === 0 ? (
            <p className="text-sm text-muted">{t('wt.noChanges', { base: data.base ? baseNote(data.base).replace(' · ', ' ') : '' })}</p>
          ) : (
            <div className={cn('grid gap-3', !stacked && 'lg:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]')}>
              <DiffFileList files={data.files} truncated={data.truncated} note={data.base ? baseNote(data.base) : ''} />
              <CommentableDiff files={data.files} mode={mode} scope={scope} comments={all} readOnly={null} onDrafted={() => undefined} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
