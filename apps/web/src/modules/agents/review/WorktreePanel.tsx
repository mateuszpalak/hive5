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

/**
 * PLQ-431 — „Zmiany w plikach” on the run page: the live, uncommitted changes of the run's
 * worktree (against the base of its review, or the start of the turn), refreshed while the agent
 * works, with the same line comments as the review. The composer steers the run in progress
 * (when it takes steers) or sends the next turn; a chat turn's comments go to the chat composer.
 */

const ACTIVE: readonly RunStatus[] = ['queued', 'running', 'blocked', 'waiting_for_runner'];

const BASE_NOTE = {
  review: ' · względem stanu przed pracą agenta (przegląd wyniku)',
  turn: ' · względem stanu przed tą turą',
  head: ' · względem ostatniego commita',
} as const;

export interface WorktreeRun {
  id: Id;
  status: RunStatus;
  actingUserId: Id;
  runner: string;
  runtime?: string | null;
  context: AgentRunContext;
}

/** the conversation a chat turn answered (its line comments go to that chat composer) */
export function chatTargetOf(context: AgentRunContext): ComposerTarget | null {
  const channelId = context['channelId'];
  if (typeof context['chatMessageId'] !== 'string' || typeof channelId !== 'string') return null;
  const threadId = typeof context['threadId'] === 'string' ? context['threadId'] : null;
  const conversationId = typeof context['conversationId'] === 'string' ? context['conversationId'] : null;
  return { channelId, threadId, conversationId };
}

/** device and hive5-core runs take corrections while they work (SDK runs are turn based) */
export const runTakesSteers = (run: Pick<WorktreeRun, 'runner' | 'runtime'>) => run.runner.startsWith('device:') || run.runtime === 'core';

export function WorktreePanel({ run, mode, className }: { run: WorktreeRun; mode: DiffMode; className?: string }) {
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
  // the turn ended: one last look at the files and at the comments' state
  const wasActive = useRef(active);
  useEffect(() => {
    if (wasActive.current && !active) {
      void worktree.refetch();
      void comments.refetch();
    }
    wasActive.current = active;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refetch is stable; only the transition matters
  }, [active]);

  const blocked = active
    ? run.actingUserId !== user.id
      ? 'Agent pracuje na zlecenie innej osoby — wyślesz komentarze, gdy skończy.'
      : runTakesSteers(run)
        ? null
        : 'Agent pracuje, a ten przebieg nie przyjmuje korekt w trakcie — wyślesz komentarze, gdy skończy.'
    : null;
  const hint = active
    ? 'Agent dostanie to w trakcie pracy, jako korektę bieżącej tury.'
    : data?.reviewId && data.latestVersion
      ? `Trafi do agenta jako „Popraw” v${data.latestVersion}: kolejna tura w tej samej sesji, na Twoim limicie.`
      : 'Trafi do agenta jako kolejna tura w tej samej sesji, na Twoim limicie.';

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
          Zmiany w plikach
        </h3>
        {active && (
          <span className="inline-flex items-center gap-1.5 text-xs text-muted">
            <Spinner className="size-3.5" /> na żywo, gdy agent pracuje
          </span>
        )}
        <span className="ml-auto flex items-center gap-2 text-xs text-muted">
          {data && <span className="tabular-nums">sprawdzono {clockTime(data.checkedAt)}</span>}
          <Button variant="ghost" size="icon-sm" aria-label="Odśwież zmiany" loading={worktree.isFetching} onClick={() => void worktree.refetch()}>
            <RefreshCw className="size-4" />
          </Button>
        </span>
      </div>

      {worktree.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> Wczytuję zmiany…
        </p>
      ) : worktree.isError || !data ? (
        <p role="alert" className="text-sm text-danger">
          {(worktree.error as Error | null)?.message ?? 'Nie udało się wczytać zmian.'}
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
              label="Wiadomość dla agenta"
              placeholder={active ? 'Skoryguj agenta w trakcie pracy…' : 'Napisz, co agent ma zrobić z tymi zmianami…'}
              hint={hint}
              blocked={blocked}
              sendLabel="Wyślij"
              sending={send.isPending}
              onSend={(text, commentIds) =>
                send
                  .mutateAsync({ text, commentIds, requestId })
                  .then((r) => {
                    setRequestId(crypto.randomUUID());
                    toast.success(r.mode === 'steer' ? 'Agent dostał komentarze w trakcie pracy' : 'Wysłano agentowi — zaczyna kolejną turę');
                    if (r.mode === 'turn' && r.runId !== run.id) void navigate({ to: '/agents/runs/$runId', params: { runId: r.runId } });
                  })
                  .catch((err: unknown) => {
                    toast.error('Nie udało się wysłać', { description: (err as Error).message });
                    throw err;
                  })
              }
            />
          )}
          {data.files.length === 0 ? (
            <p className="text-sm text-muted">Agent nie zmienił jeszcze żadnych plików{data.base ? BASE_NOTE[data.base].replace(' · ', ' ') : ''}.</p>
          ) : (
            <div className="grid gap-3 lg:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
              <DiffFileList files={data.files} truncated={data.truncated} note={data.base ? BASE_NOTE[data.base] : ''} />
              <CommentableDiff files={data.files} mode={mode} scope={scope} comments={all} readOnly={null} onDrafted={() => undefined} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
