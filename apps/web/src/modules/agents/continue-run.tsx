import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, CircleStop, CornerDownRight, Hourglass, MessageSquarePlus, RotateCcw, Send } from 'lucide-react';
import {
  CONTINUABLE_RUN_STATUSES,
  MAX_CONTINUE_TEXT,
  payerBlockReason,
  type ContinueRunPreview,
  type ContinueRunRequest,
  type ContinueRunResponse,
  type Id,
  type ReleaseRunResponse,
  type RunStatus,
} from '@hive/contracts';
import { api, formatDateParts, formatTime, useServerCapability, useSession } from '@/shell';
import { Badge, Button, cn, ComposerField, Input, Switch, toast } from '@/ui';
import type { AgentRunDetails } from './types';
import { continueMessages } from './continue.messages';

const { t } = continueMessages;

/**
 * PLQ-613 (D67, PLQ-605 e1): "Add an instruction" after a run ends. The server decides how it goes
 * (`GET /runs/:id/continue`): the payer resumes the same session; anyone else who may read the run,
 * or the payer who asks to "Start fresh", gets a new session with context on their own devices and
 * limit (D9, D60 c1); a run whose result waits for review continues as "Revise" (D28). The new run
 * opens after sending.
 */

/** the hash that opens a run page with "Add an instruction" focused (task runs, chat) */
export const CONTINUE_HASH = 'continue';

export const continueKeys = { preview: (runId: Id) => ['agents', 'continue-preview', runId] as const };

export const isContinuable = (status: RunStatus) => (CONTINUABLE_RUN_STATUSES as readonly string[]).includes(status);

/** how a continuation would go for me (only asked when the server can continue runs and the run has ended) */
export function useContinuePreview(runId: Id, enabled: boolean) {
  const supported = useServerCapability('run-continue') === true;
  return useQuery({
    queryKey: continueKeys.preview(runId),
    queryFn: () => api.get<ContinueRunPreview>(`/api/agents/runs/${runId}/continue`),
    enabled: supported && enabled,
    staleTime: 15_000,
    retry: false,
  });
}

export function useContinueRun() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (input: { runId: Id } & ContinueRunRequest) => {
      const { runId, ...body } = input;
      return api.post<ContinueRunResponse>(`/api/agents/runs/${runId}/continue`, body);
    },
    onSuccess: (out) => {
      toast.success(t('started'));
      void navigate({ to: '/agents/runs/$runId', params: { runId: out.run.id } });
    },
    onError: (err) => toast.error(t('failed'), { description: (err as Error).message }),
  });
}

/** the continuation of a run: what it continues and whether its session was the same */
export function runContinuation(run: Pick<AgentRunDetails, 'context'>): { runId: Id; session: 'same' | 'new' } | null {
  const c = run.context['continuation'] as { runId?: unknown; session?: unknown } | undefined;
  return c && typeof c.runId === 'string' && (c.session === 'same' || c.session === 'new') ? { runId: c.runId, session: c.session } : null;
}

/** Header line of a continuation run: a link to the run it continues. */
export function ContinuationNote({ run }: { run: Pick<AgentRunDetails, 'context'> }) {
  const c = runContinuation(run);
  if (!c) return null;
  return (
    <Link to="/agents/runs/$runId" params={{ runId: c.runId }} className="flex w-fit max-w-full items-center gap-1 text-xs text-link hover:text-link-hover hover:underline" data-testid="run-continues">
      <CornerDownRight className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{t(c.session === 'same' ? 'continues.same' : 'continues.new')}</span>
    </Link>
  );
}

/**
 * The instruction field: the text, "Start fresh" for the payer while the same session is there, Send.
 * On the run page it is the chat composer's field (D70: one rounded field with the round send button
 * inside, Enter sends, Shift+Enter adds a line); the compact form in a chat work block stays one row.
 */
function ContinueForm({ runId, preview, autoFocus = false, compact = false, onCancel }: { runId: Id; preview: ContinueRunPreview; autoFocus?: boolean; compact?: boolean; onCancel?: () => void }) {
  const [text, setText] = useState('');
  const [fresh, setFresh] = useState(false);
  const [requestId] = useState(() => crypto.randomUUID());
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const send = useContinueRun();
  useEffect(() => {
    if (autoFocus) (compact ? input.current : field.current)?.focus();
  }, [autoFocus, compact]);
  const canFresh = preview.payer && preview.mode === 'same_session';
  const submit = () => {
    const value = text.trim();
    if (value) send.mutate({ runId, text: value, requestId, ...(canFresh && fresh ? { fresh: true } : {}) });
  };
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {compact ? (
        <div className="flex items-center gap-2">
          <Input
            ref={input}
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder={t('placeholder')}
            aria-label={t('label')}
            className="flex-1"
            maxLength={MAX_CONTINUE_TEXT}
            controlSize="sm"
          />
          {onCancel && (
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {t('cancel')}
            </Button>
          )}
          <Button type="submit" size="sm" variant="primary" icon={<Send className="size-3.5" />} loading={send.isPending} disabled={!text.trim()}>
            {t('send')}
          </Button>
        </div>
      ) : (
        <ComposerField
          ref={field}
          value={text}
          onChange={setText}
          onSubmit={submit}
          placeholder={t('placeholder')}
          aria-label={t('label')}
          maxLength={MAX_CONTINUE_TEXT}
          sendLabel={t('send')}
          sendTitle={t('sendTitle')}
          sending={send.isPending}
        />
      )}
      {canFresh && (
        <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs text-muted sm:min-h-0" title={t('freshHint')}>
          <Switch checked={fresh} onChange={setFresh} label={t('fresh')} />
          <span>
            <span className="font-medium text-fg">{t('fresh')}</span> · {t('freshHint')}
          </span>
        </label>
      )}
    </form>
  );
}

/** PLQ-617: "18:40" today, else "5 Dec, 18:40" (in the person's language) */
export function windowEndLabel(iso: string, now: Date = new Date()): string {
  const end = new Date(iso);
  return end.toDateString() === now.toDateString() ? formatTime(end) : formatDateParts(end, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** what the continuation will be, in one line (PLQ-617: with the end of the resume window) */
function modeLine(preview: ContinueRunPreview): string {
  if (preview.mode === 'same_session' && preview.windowEndsAt) return t('mode.same_session_until', { time: windowEndLabel(preview.windowEndsAt) });
  return preview.mode ? t(`mode.${preview.mode}`) : '';
}

/** PLQ-617 (D67 c1): "End": the session's window ends now (the device saves and removes a kept worktree) */
function useEndRun(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<ReleaseRunResponse>(`/api/agents/runs/${runId}/release`, {}),
    onSuccess: () => {
      toast.success(t('end.done'));
      void qc.invalidateQueries({ queryKey: continueKeys.preview(runId) });
    },
    onError: (err) => toast.error(t('end.failed'), { description: (err as Error).message }),
  });
}

/**
 * Run page, where the correction field is while the run works: after the end, "Add an instruction".
 * Also: a same-session continuation whose device never came online (g1) offers "Start fresh on
 * another device" for its payer.
 */
export function RunContinueBox({ run, status, className }: { run: AgentRunDetails; status: RunStatus; /** the page column (width and side padding) */ className?: string }) {
  const { user } = useSession();
  const ended = isContinuable(status);
  const preview = useContinuePreview(run.id, ended);
  const hash = useLocation({ select: (l) => l.hash });
  const focus = hash.replace(/^#/, '') === CONTINUE_HASH;
  const continuation = runContinuation(run);
  const restart = useContinueRun();
  const blocked = status === 'failed' && continuation?.session === 'same' && run.actingUserId === user.id && payerBlockReason(run.error) === 'no_runner';
  const p = preview.data;
  const end = useEndRun(run.id);
  if (!ended || !p?.mode) return null;
  return (
    // D70: like the chat composer, the field sits on the plane under the transcript, in the page column
    <section className={cn('shrink-0 space-y-2 pt-2 pb-3 md:pb-[max(0.75rem,env(safe-area-inset-bottom))]', className)} aria-label={t('action')} data-testid="run-continue">
      {blocked && continuation && (
        <div className="flex flex-col gap-2 text-sm sm:flex-row sm:items-center" data-testid="run-continue-blocked">
          <p className="min-w-0 flex-1 text-muted">{t('blocked.text')}</p>
          <Button
            size="sm"
            variant="outline"
            icon={<RotateCcw className="size-3.5" />}
            loading={restart.isPending}
            className="self-start sm:self-auto"
            onClick={() => restart.mutate({ runId: continuation.runId, text: run.prompt, fresh: true, requestId: `fresh:${run.id}` })}
          >
            {t('blocked.action')}
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        {/* PLQ-617: "Wait for me" is a neutral chip (the issue's choice; nothing waits for an approval) */}
        <Badge tone="neutral" data-testid={p.waiting ? 'run-waiting' : undefined}>
          {p.waiting ? <Hourglass aria-hidden /> : <CheckCircle2 aria-hidden />}
          {p.waiting ? t('chip.waiting') : t(status === 'succeeded' ? 'chip.done' : 'chip.ended')}
        </Badge>
        <span className="min-w-0 flex-1">{modeLine(p)}</span>
        {p.outsideWorkflow && <span className="min-w-0">{t('outsideWorkflow')}</span>}
        {p.waiting && p.canEnd && (
          <Button size="sm" variant="outline" icon={<CircleStop className="size-3.5" />} loading={end.isPending} onClick={() => end.mutate()} title={t('end.hint')} data-testid="run-end">
            {t('end.action')}
          </Button>
        )}
      </div>
      <ContinueForm runId={run.id} preview={p} autoFocus={focus} />
    </section>
  );
}

/**
 * Chat work block (D67 e1): "Add instruction" under a finished agent reply in a channel (the
 * footer of the opened steps). Not in a DM: there people simply write on. The new run opens after
 * sending. The button and the form share the preview query.
 */
function useWorkBlockPreview(runId: Id, status: RunStatus): ContinueRunPreview | null {
  const p = useContinuePreview(runId, isContinuable(status)).data;
  return p?.mode && !p.direct ? p : null;
}

export function WorkBlockContinueButton({ runId, status, onOpen }: { runId: Id; status: RunStatus; onOpen: () => void }) {
  if (!useWorkBlockPreview(runId, status)) return null;
  return (
    <button type="button" onClick={onOpen} className="inline-flex items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline" data-testid="work-block-continue">
      <MessageSquarePlus className="size-3.5" aria-hidden />
      {t('action')}
    </button>
  );
}

export function WorkBlockContinueForm({ runId, status, onClose }: { runId: Id; status: RunStatus; onClose: () => void }) {
  const p = useWorkBlockPreview(runId, status);
  if (!p) return null;
  return (
    <div className="space-y-1 border-t border-border px-2 pt-2 pb-1" data-testid="work-block-continue-form">
      <p className="text-xs text-muted">
        {modeLine(p)}
        {p.outsideWorkflow ? ` ${t('outsideWorkflow')}` : ''}
      </p>
      <ContinueForm runId={runId} preview={p} autoFocus compact onCancel={onClose} />
    </div>
  );
}
