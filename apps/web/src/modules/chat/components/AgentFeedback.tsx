import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Lock, ThumbsDown, ThumbsUp } from 'lucide-react';
import { AGENT_FEEDBACK_REASON_LABELS, AGENT_FEEDBACK_REASONS, type AgentFeedbackReason, type AgentFeedbackResult, type AgentFeedbackRating, type Id } from '@hive/contracts';
import { api } from '@/shell';
import { Button, cn, Textarea, toast } from '@/ui';
import type { ChatMessage } from '../types';

/**
 * Private feedback on an agent reply: 👍 / 👎 that only the rater sees (never a public count in the
 * channel). A 👎 opens „Co poprawić?” right under the reply; what the person writes becomes a lesson
 * in the agent's memory (the owner's at once, anyone else's after the owner accepts it).
 */

type Ratings = Record<Id, AgentFeedbackRating>;
const ratingsKey = (channelId: Id) => ['chat', 'agent-feedback', channelId] as const;

/** a finished reply of an agent (not a refusal note, not streaming) */
export function isRateableAgentReply(m: Pick<ChatMessage, 'author' | 'metadata' | 'deletedAt' | 'pending'>): boolean {
  if (m.author.kind !== 'agent' || m.deletedAt || m.pending) return false;
  const md = m.metadata ?? {};
  return md['streaming'] !== true && md['kind'] !== 'agent_unavailable';
}

/** my ratings in the channel — one request per channel, shared by every message */
export function useMyRating(channelId: Id, messageId: Id, enabled: boolean): AgentFeedbackRating | null {
  const q = useQuery({
    queryKey: ratingsKey(channelId),
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async () => (await api.get<{ ratings: Ratings }>('/api/agents/feedback/mine', { query: { channelId } })).ratings,
  });
  return q.data?.[messageId] ?? null;
}

type RateInput = { rating: AgentFeedbackRating | null; reasons?: AgentFeedbackReason[]; comment?: string };

export function useRateAgentReply(m: Pick<ChatMessage, 'id' | 'channelId'>) {
  const qc = useQueryClient();
  const key = ratingsKey(m.channelId);
  return useMutation({
    mutationFn: async (input: RateInput) => {
      if (input.rating === null) {
        await api.delete(`/api/agents/feedback/${m.id}`);
        return null;
      }
      return (await api.put<{ feedback: AgentFeedbackResult }>('/api/agents/feedback', { messageId: m.id, rating: input.rating, reasons: input.reasons ?? [], comment: input.comment ?? '' })).feedback;
    },
    onMutate: async (input) => {
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<Ratings>(key);
      qc.setQueryData<Ratings>(key, (prev) => {
        const next = { ...prev };
        if (input.rating) next[m.id] = input.rating;
        else delete next[m.id];
        return next;
      });
      return { before };
    },
    onError: (err, _input, c) => {
      qc.setQueryData(key, c?.before);
      toast.error('Nie udało się zapisać oceny', { description: (err as Error).message });
    },
  });
}

/** 👍 / 👎 in the message toolbar (agent replies only) */
export function FeedbackButtons({ rating, onUp, onDown }: { rating: AgentFeedbackRating | null; onUp: () => void; onDown: () => void }) {
  return (
    <>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={rating === 'up'}
        aria-label="Dobra odpowiedź"
        title="Dobra odpowiedź — ocenę widzisz tylko Ty i właściciel agenta"
        className={cn(rating === 'up' && 'bg-success-soft text-success hover:bg-success-soft hover:text-success')}
        onClick={onUp}
      >
        <ThumbsUp className="size-4" fill={rating === 'up' ? 'currentColor' : 'none'} />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={rating === 'down'}
        aria-label="Słaba odpowiedź — co poprawić?"
        title="Słaba odpowiedź — powiedz agentowi, co poprawić (prywatnie)"
        className={cn(rating === 'down' && 'bg-danger-soft text-danger hover:bg-danger-soft hover:text-danger')}
        onClick={onDown}
      >
        <ThumbsDown className="size-4" fill={rating === 'down' ? 'currentColor' : 'none'} />
      </Button>
    </>
  );
}

/** the private mark of my rating next to the time of the reply */
export function MyRatingMark({ rating }: { rating: AgentFeedbackRating }) {
  const Icon = rating === 'up' ? ThumbsUp : ThumbsDown;
  return (
    <span className="inline-flex shrink-0 items-center text-subtle" title={rating === 'up' ? 'Oceniłeś tę odpowiedź dobrze — widzisz to tylko Ty' : 'Oceniłeś tę odpowiedź słabo — widzisz to tylko Ty'}>
      <Icon className="size-3" aria-hidden />
      <span className="sr-only">{rating === 'up' ? 'Twoja ocena: dobra odpowiedź' : 'Twoja ocena: słaba odpowiedź'}</span>
    </span>
  );
}

/** „Co poprawić?” — inline under the reply, only the rater sees it */
export function FeedbackPanel({ m, agentName, onClose }: { m: Pick<ChatMessage, 'id' | 'channelId'>; agentName: string; onClose: () => void }) {
  const [reasons, setReasons] = useState<AgentFeedbackReason[]>([]);
  const [comment, setComment] = useState('');
  const rate = useRateAgentReply(m);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('button[aria-pressed]')?.focus();
  }, []);
  const toggle = (r: AgentFeedbackReason) => setReasons((prev) => (prev.includes(r) ? prev.filter((x) => x !== r) : [...prev, r]));
  const empty = reasons.length === 0 && !comment.trim();
  const submit = () =>
    rate.mutate(
      { rating: 'down', reasons, comment: comment.trim() },
      {
        onSuccess: (res) => {
          onClose();
          if (res?.lesson === 'shared') toast.success(`${agentName} zapamięta tę lekcję`, { description: 'Lekcja trafiła do wspólnej pamięci agenta.' });
          else if (res?.lesson === 'suggested') toast.success('Dziękujemy — uwaga trafiła do właściciela agenta', { description: 'Agent zacznie z niej korzystać, gdy właściciel ją zatwierdzi.' });
        },
      },
    );
  return (
    <div
      ref={ref}
      role="group"
      aria-label="Co poprawić w tej odpowiedzi?"
      className="mt-2 max-w-xl animate-pop-in rounded-xl border border-border bg-surface p-3 shadow-raised"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <p className="text-sm font-semibold text-fg">Co poprawić?</p>
        <p className="inline-flex items-center gap-1 text-xs text-muted">
          <Lock className="size-3" aria-hidden />
          Widzisz to tylko Ty
        </p>
      </div>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {AGENT_FEEDBACK_REASONS.map((r) => {
          const on = reasons.includes(r);
          return (
            <button
              key={r}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(r)}
              className={cn(
                'h-7 rounded-full border px-2.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                on ? 'border-accent/60 bg-accent-soft text-fg dark:bg-accent/15' : 'border-border bg-surface text-muted hover:bg-surface-2 hover:text-fg',
              )}
            >
              {AGENT_FEEDBACK_REASON_LABELS[r]}
            </button>
          );
        })}
      </div>
      <Textarea
        className="mt-2 min-h-16 text-sm"
        value={comment}
        maxLength={2000}
        onChange={(e) => setComment(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !empty) {
            e.preventDefault();
            submit();
          }
        }}
        placeholder={`Jak ${agentName} powinien odpowiedzieć następnym razem? (opcjonalnie)`}
        aria-label="Twoja uwaga dla agenta"
      />
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 basis-56 text-xs text-muted">Uwaga trafi do pamięci agenta jako lekcja. Gdy nie jesteś właścicielem agenta, najpierw ją zatwierdzi.</p>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {empty ? 'Zamknij' : 'Anuluj'}
        </Button>
        <Button size="sm" variant="primary" disabled={empty} loading={rate.isPending} onClick={submit}>
          Wyślij
        </Button>
      </div>
    </div>
  );
}
