import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { useLocation, useNavigate } from '@tanstack/react-router';
import { CircleStop, Hourglass, RotateCcw } from 'lucide-react';
import {
  errorMessage,
  isRunActive,
  MAX_CONTINUE_TEXT,
  payerBlockReason,
  type AgentRunContext,
  type AgentRunDetails,
  type ContinueRunPreview,
  type DiffComment,
  type Id,
  type ResultReview,
  type RunStatus,
} from '@hive/contracts';
import { api, useSession, type ComposerTarget } from '@/shell';
import { Badge, Button, cn, ComposerField, toast } from '@/ui';
import { canStartFresh, CONTINUE_HASH, FreshSwitch, isContinuable, modeLine, runContinuation, useContinuePreview, useContinueRun, useEndRun } from '../continue-run';
import { continueMessages } from '../continue.messages';
import { useDiffComments, useSendReviewComments, useSendRunComments } from '../review/comments-api';
import { ChatComposerBridge, DraftChips, type MessageDraft } from '../review/DiffComments';
import { reviewMessages } from '../review/messages';
import { runMessages } from '../run.messages';
import { pageMessages } from './page.messages';

const { t } = pageMessages;
const { t: tr } = runMessages;
const { t: tc } = continueMessages;
const { t: tv } = reviewMessages;

export function chatTargetOf(context: AgentRunContext): ComposerTarget | null {
  const channelId = context['channelId'];
  if (typeof context['chatMessageId'] !== 'string' || typeof channelId !== 'string') return null;
  const threadId = typeof context['threadId'] === 'string' ? context['threadId'] : null;
  const conversationId = typeof context['conversationId'] === 'string' ? context['conversationId'] : null;
  return { channelId, threadId, conversationId };
}

const chatPath = ({ channelId, threadId, conversationId }: ComposerTarget): string => {
  const query = new URLSearchParams();
  if (conversationId && !threadId) query.set('c', conversationId);
  if (threadId) query.set('thread', threadId);
  const search = query.toString();
  return `/chat/${channelId}${search ? `?${search}` : ''}`;
};

export const runTakesSteers = (run: Pick<AgentRunDetails, 'runner' | 'runtime'>) => run.runner.startsWith('device:') || run.runtime === 'core';

export interface RunMessageProps {
  run: AgentRunDetails;
  status: RunStatus;
  review: ResultReview | null;
  onShowComment: (commentId: Id) => void;
  fieldRef?: Ref<HTMLTextAreaElement>;
  className?: string;
}

interface Draftable {
  text: string;
  onText: (text: string) => void;
}

type MessageProps = Omit<RunMessageProps, 'className'> & Draftable;

export function RunMessage({ className, ...rest }: RunMessageProps) {
  const [text, setText] = useState('');
  const props: MessageProps = { ...rest, text, onText: setText };
  return (
    <section aria-label={t('field.label')} data-testid="run-message" className="w-full shrink-0 border-t border-line bg-bg pt-2.5 pb-3 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <div className={cn('space-y-2', className)}>{isRunActive(props.status) ? <SteerMessage {...props} /> : <NextMessage {...props} />}</div>
    </section>
  );
}

const ownDrafts = (comments: readonly DiffComment[] | undefined, userId: Id) => (comments ?? []).filter((c) => c.state === 'draft' && c.author.id === userId);

function useRunDrafts(runId: Id): MessageDraft[] {
  const { user } = useSession();
  const comments = useDiffComments({ kind: 'run', runId }).data;
  return ownDrafts(comments, user.id).map((comment) => ({ comment, scope: { kind: 'run', runId } }));
}

function useReviewDrafts(reviewId: Id | null): MessageDraft[] {
  const { user } = useSession();
  const comments = useDiffComments(reviewId ? { kind: 'review', reviewId } : null).data;
  return reviewId ? ownDrafts(comments, user.id).map((comment) => ({ comment, scope: { kind: 'review', reviewId } })) : [];
}

const idsOf = (drafts: readonly MessageDraft[]) => drafts.map((d) => d.comment.id);

interface FieldProps extends Draftable {
  drafts: readonly MessageDraft[];
  onShowComment: (commentId: Id) => void;
  placeholder: string;
  blocked?: string | null;
  sending: boolean;
  onSend: (text: string, requestId: string) => Promise<unknown>;
  fieldRef?: Ref<HTMLTextAreaElement> | undefined;
  children?: ReactNode;
}

function Field({ text, onText, drafts, onShowComment, placeholder, blocked = null, sending, onSend, fieldRef, children }: FieldProps) {
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const send = () =>
    void onSend(text.trim(), requestId).then(
      () => {
        onText('');
        setRequestId(crypto.randomUUID());
      },
      () => undefined,
    );
  return (
    <>
      <DraftChips drafts={drafts} onShow={onShowComment} />
      <ComposerField
        ref={fieldRef}
        value={text}
        onChange={onText}
        onSubmit={send}
        allowEmpty={drafts.length > 0}
        disabled={blocked !== null}
        placeholder={blocked ?? placeholder}
        title={blocked ?? undefined}
        aria-label={t('field.label')}
        maxLength={MAX_CONTINUE_TEXT}
        sendLabel={tc('send')}
        sendTitle={tc('sendTitle')}
        sending={sending}
        sendTestId="run-message-send"
      />
      {children}
    </>
  );
}

function ChatDrafts({ run, drafts }: { run: AgentRunDetails; drafts: readonly MessageDraft[] }) {
  const navigate = useNavigate();
  const target = chatTargetOf(run.context);
  if (!target || !drafts.length) return null;
  return <ChatComposerBridge drafts={drafts.map((d) => d.comment)} target={target} onOpen={() => void navigate({ to: chatPath(target) })} />;
}

function useSendDrafts(runId: Id) {
  const navigate = useNavigate();
  const send = useSendRunComments(runId);
  const submit = (text: string, commentIds: Id[], requestId: string) =>
    send.mutateAsync({ text, commentIds, requestId }).then(
      (r) => {
        toast.success(r.mode === 'steer' ? tv('wt.steered') : tv('wt.turnSent'));
        if (r.mode === 'turn' && r.runId !== runId) void navigate({ to: '/agents/runs/$runId', params: { runId: r.runId } });
      },
      (err: unknown) => {
        toast.error(tv('wt.sendFailed'), { description: errorMessage(err) });
        throw err;
      },
    );
  return { submit, sending: send.isPending };
}

function steerBlock(run: AgentRunDetails, status: RunStatus, userId: Id): string | null {
  if (run.actingUserId !== userId) return tv('wt.otherPerson');
  if (!runTakesSteers(run)) return tv('wt.noSteer');
  return status === 'running' || status === 'blocked' ? null : t('field.notStarted');
}

function SteerMessage({ run, status, onShowComment, fieldRef, text, onText }: MessageProps) {
  const { user } = useSession();
  const [steering, setSteering] = useState(false);
  const drafts = useRunDrafts(run.id);
  const withDrafts = useSendDrafts(run.id);
  const inChat = chatTargetOf(run.context) !== null;
  const attached = inChat ? [] : drafts;
  const steer = async (text: string) => {
    setSteering(true);
    try {
      await api.post(`/api/agents/runs/${run.id}/steer`, { text });
      toast.success(tr('steer.sent'));
    } catch (err) {
      toast.error(tr('steer.failed'), { description: errorMessage(err) });
      throw err;
    } finally {
      setSteering(false);
    }
  };
  return (
    <>
      <ChatDrafts run={run} drafts={drafts} />
      <Field
        fieldRef={fieldRef}
        text={text}
        onText={onText}
        drafts={attached}
        onShowComment={onShowComment}
        placeholder={tr('steer.placeholder')}
        blocked={steerBlock(run, status, user.id)}
        sending={steering || withDrafts.sending}
        onSend={(text, requestId) => (attached.length ? withDrafts.submit(text, idsOf(attached), requestId) : steer(text))}
      />
    </>
  );
}

function NextMessage(props: MessageProps) {
  const { review } = props;
  const toRevise = review !== null && review.canDecide && review.merge === null;
  return toRevise ? <ReviseMessage {...props} review={review} /> : <ContinueMessage {...props} />;
}

function useFocusFromAddress(fieldRef: Ref<HTMLTextAreaElement> | undefined, ready: boolean) {
  const hash = useLocation({ select: (l) => l.hash });
  const asked = hash.replace(/^#/, '') === CONTINUE_HASH;
  const done = useRef(false);
  useEffect(() => {
    if (!asked || !ready || done.current) return;
    done.current = true;
    if (fieldRef && 'current' in fieldRef) fieldRef.current?.focus();
  }, [asked, ready, fieldRef]);
}

function ReviseMessage({ run, status, review, onShowComment, fieldRef, text, onText }: MessageProps & { review: ResultReview }) {
  const navigate = useNavigate();
  const revise = useSendReviewComments(review.id);
  const drafts = [...useReviewDrafts(review.id), ...useRunDrafts(run.id)];
  const preview = useContinuePreview(run.id, isContinuable(status)).data;
  const revising = review.status === 'revising';
  useFocusFromAddress(fieldRef, !revising);
  const send = (feedback: string, requestId: string) =>
    revise.mutateAsync({ version: review.latestVersion, feedback, commentIds: idsOf(drafts), requestId }).then(
      (r) => {
        toast.success(drafts.length ? tv('panel.sentWithComments') : tv('panel.sent'));
        void navigate({ to: '/agents/runs/$runId', params: { runId: r.runId } });
      },
      (err: unknown) => {
        toast.error(tv('panel.sendFailed'), { description: errorMessage(err) });
        throw err;
      },
    );
  return (
    <Field
      fieldRef={fieldRef}
      text={text}
      onText={onText}
      drafts={drafts}
      onShowComment={onShowComment}
      placeholder={tv('panel.whatToFix', { version: review.latestVersion })}
      blocked={revising ? t('field.revising') : null}
      sending={revise.isPending}
      onSend={send}
    >
      {!revising && <ContinueHints run={run} preview={preview} line={t('field.revise')} />}
    </Field>
  );
}

function ContinueMessage({ run, status, onShowComment, fieldRef, text, onText }: MessageProps) {
  const query = useContinuePreview(run.id, isContinuable(status));
  const preview = query.data;
  const [fresh, setFresh] = useState(false);
  const next = useContinueRun();
  const drafts = useRunDrafts(run.id);
  const withDrafts = useSendDrafts(run.id);
  const attached = chatTargetOf(run.context) ? [] : drafts;
  const canContinue = Boolean(preview?.mode);
  useFocusFromAddress(fieldRef, canContinue);
  const offerFresh = preview !== undefined && canStartFresh(preview) && attached.length === 0;
  const blocked = canContinue || attached.length ? null : query.isLoading ? tc('placeholder') : t('field.cannotContinue');
  return (
    <>
      <RestartElsewhere run={run} status={status} canContinue={canContinue} />
      <ChatDrafts run={run} drafts={drafts} />
      <Field
        fieldRef={fieldRef}
        text={text}
        onText={onText}
        drafts={attached}
        onShowComment={onShowComment}
        placeholder={tc('placeholder')}
        blocked={blocked}
        sending={next.isPending || withDrafts.sending}
        onSend={(text, requestId) =>
          attached.length ? withDrafts.submit(text, idsOf(attached), requestId) : next.mutateAsync({ runId: run.id, text, requestId, ...(offerFresh && fresh ? { fresh: true } : {}) })
        }
      >
        {preview?.mode && (
          <ContinueHints run={run} preview={preview} line={modeLine(preview)}>
            {offerFresh && <FreshSwitch checked={fresh} onChange={setFresh} />}
          </ContinueHints>
        )}
      </Field>
    </>
  );
}

function ContinueHints({ run, preview, line, children }: { run: AgentRunDetails; preview: ContinueRunPreview | undefined; line: string; children?: ReactNode }) {
  const end = useEndRun(run.id);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-xs text-muted">
      {preview?.waiting && (
        <Badge tone="neutral" data-testid="run-waiting">
          <Hourglass aria-hidden />
          {tc('chip.waiting')}
        </Badge>
      )}
      <span className="min-w-0">{line}</span>
      {preview?.outsideWorkflow && <span className="min-w-0">{tc('outsideWorkflow')}</span>}
      {children}
      {preview?.waiting && preview.canEnd && (
        <Button size="sm" variant="outline" icon={<CircleStop className="size-3.5" />} loading={end.isPending} onClick={() => end.mutate()} title={tc('end.hint')} data-testid="run-end">
          {tc('end.action')}
        </Button>
      )}
    </div>
  );
}

function RestartElsewhere({ run, status, canContinue }: { run: AgentRunDetails; status: RunStatus; canContinue: boolean }) {
  const { user } = useSession();
  const restart = useContinueRun();
  const continuation = runContinuation(run);
  const waitedInVain = status === 'failed' && continuation?.session === 'same' && run.actingUserId === user.id && payerBlockReason(run.error) === 'no_runner';
  if (!waitedInVain || !canContinue) return null;
  return (
    <div className="flex flex-col gap-2 text-sm sm:flex-row sm:items-center" data-testid="run-continue-blocked">
      <p className="min-w-0 flex-1 text-muted">{tc('blocked.text')}</p>
      <Button
        size="sm"
        variant="outline"
        icon={<RotateCcw className="size-3.5" />}
        loading={restart.isPending}
        className="self-start sm:self-auto"
        onClick={() => restart.mutate({ runId: continuation.runId, text: run.prompt, fresh: true, requestId: `fresh:${run.id}` })}
      >
        {tc('blocked.action')}
      </Button>
    </div>
  );
}
