import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CornerDownRight, MessageSquarePlus, Send } from 'lucide-react';
import {
  continueRunPreviewSchema,
  continueRunResponseSchema,
  releaseRunResponseSchema,
  CONTINUABLE_RUN_STATUSES,
  MAX_CONTINUE_TEXT,
  type ContinueRunPreview,
  type ContinueRunRequest,
  type Id,
  type RunStatus,
  errorMessage,
} from '@hive/contracts';
import { api, formatDateParts, formatTime } from '@/shell';
import { Button, Input, Switch, toast } from '@/ui';
import type { AgentRunDetails } from './types';
import { continueMessages } from './continue.messages';

const { t } = continueMessages;

export const CONTINUE_HASH = 'continue';

export const continueKeys = { preview: (runId: Id) => ['agents', 'continue-preview', runId] as const };

export const isContinuable = (status: RunStatus) => CONTINUABLE_RUN_STATUSES.includes(status);

export function useContinuePreview(runId: Id, enabled: boolean) {
  return useQuery({
    queryKey: continueKeys.preview(runId),
    queryFn: () => api.get(`/api/agents/runs/${runId}/continue`, continueRunPreviewSchema),
    enabled,
    staleTime: 15_000,
    retry: false,
  });
}

export function useContinueRun() {
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (input: { runId: Id } & ContinueRunRequest) => {
      const { runId, ...body } = input;
      return api.post(`/api/agents/runs/${runId}/continue`, body, continueRunResponseSchema);
    },
    onSuccess: (out) => {
      toast.success(t('started'));
      void navigate({ to: '/agents/runs/$runId', params: { runId: out.run.id } });
    },
    onError: (err) => toast.error(t('failed'), { description: errorMessage(err) }),
  });
}

export function runContinuation(run: Pick<AgentRunDetails, 'context'>): { runId: Id; session: 'same' | 'new' } | null {
  const c = run.context['continuation'] as { runId?: unknown; session?: unknown } | undefined;
  return c && typeof c.runId === 'string' && (c.session === 'same' || c.session === 'new') ? { runId: c.runId, session: c.session } : null;
}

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

export const canStartFresh = (preview: ContinueRunPreview): boolean => preview.payer && preview.mode === 'same_session';

export function FreshSwitch({ checked, onChange }: { checked: boolean; onChange: (fresh: boolean) => void }) {
  return (
    <label className="flex min-h-10 cursor-pointer items-center gap-2 text-xs text-muted sm:min-h-0" title={t('freshHint')}>
      <Switch checked={checked} onChange={onChange} label={t('fresh')} />
      <span>
        <span className="font-medium text-fg">{t('fresh')}</span> · {t('freshHint')}
      </span>
    </label>
  );
}

function ContinueForm({ runId, preview, onCancel }: { runId: Id; preview: ContinueRunPreview; onCancel: () => void }) {
  const [text, setText] = useState('');
  const [fresh, setFresh] = useState(false);
  const canFresh = canStartFresh(preview);
  const [requestId] = useState(() => crypto.randomUUID());
  const input = useRef<HTMLInputElement>(null);
  const send = useContinueRun();
  useEffect(() => input.current?.focus(), []);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        const value = text.trim();
        if (value) send.mutate({ runId, text: value, requestId, ...(canFresh && fresh ? { fresh: true } : {}) });
      }}
    >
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
        <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="submit" size="sm" variant="primary" icon={<Send className="size-3.5" />} loading={send.isPending} disabled={!text.trim()}>
          {t('send')}
        </Button>
      </div>
      {canFresh && <FreshSwitch checked={fresh} onChange={setFresh} />}
    </form>
  );
}

export function windowEndLabel(iso: string, now: Date = new Date()): string {
  const end = new Date(iso);
  return end.toDateString() === now.toDateString() ? formatTime(end) : formatDateParts(end, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function modeLine(preview: ContinueRunPreview): string {
  if (preview.mode === 'same_session' && preview.windowEndsAt) return t('mode.same_session_until', { time: windowEndLabel(preview.windowEndsAt) });
  return preview.mode ? t(`mode.${preview.mode}`) : '';
}

export function useEndRun(runId: Id) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post(`/api/agents/runs/${runId}/release`, {}, releaseRunResponseSchema),
    onSuccess: () => {
      toast.success(t('end.done'));
      void qc.invalidateQueries({ queryKey: continueKeys.preview(runId) });
    },
    onError: (err) => toast.error(t('end.failed'), { description: errorMessage(err) }),
  });
}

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
      <ContinueForm runId={runId} preview={p} onCancel={onClose} />
    </div>
  );
}
