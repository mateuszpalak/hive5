import { useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { errorMessage, isRunTerminal, type DiffLineRange, type Id, type ReviewQuestion } from '@hive/contracts';
import { Button, Markdown, Textarea, toast } from '@/ui';
import { relativeTime } from '../../format';
import type { LineTalk } from '../DiffComments';
import { reviewMessages } from '../messages';
import { useAskQuestion } from './talk-api';
import { reviewTalkMessages } from './talk.messages';

const { t } = reviewTalkMessages;

export const runLinkClass = 'font-medium text-link underline-offset-2 hover:underline';

export function QuestionCard({ question: q, agentName }: { question: ReviewQuestion; agentName: string }) {
  return (
    <article className="space-y-2 rounded-lg border border-line bg-bg px-3 py-2 text-sm" data-testid="review-question">
      <div>
        <p className="flex flex-wrap gap-x-2 text-xs text-muted">
          <span className="font-medium text-ink">{q.author.name ?? reviewMessages.t('someone')}</span>
          <span>{relativeTime(q.createdAt)}</span>
        </p>
        <p className="whitespace-pre-wrap">{q.body}</p>
      </div>
      <div role="status" className="border-t border-line pt-2">
        {q.answer !== null ? (
          <>
            <p className="text-xs font-medium">{agentName}</p>
            <Markdown>{q.answer}</Markdown>
          </>
        ) : (
          <p className="flex flex-wrap gap-x-2 text-muted">
            {t(isRunTerminal(q.status) ? 'ask.noAnswer' : 'ask.waiting', { agent: agentName })}
            <Link to="/agents/runs/$runId" params={{ runId: q.runId }} className={runLinkClass}>
              {t('ask.open')}
            </Link>
          </p>
        )}
      </div>
    </article>
  );
}

export function AskForm({ range, onAsk, onDone }: { range: DiffLineRange; onAsk: LineTalk['ask']; onDone: () => void }) {
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const id = useId();
  const send = async () => {
    setSending(true);
    if (await onAsk(range, body.trim())) onDone();
    setSending(false);
  };
  return (
    <form
      className="w-full space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (body.trim()) void send();
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">
        {t('ask.label', { path: range.path })}
      </label>
      <Textarea id={id} rows={2} autoFocus maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} />
      <p className="text-xs text-muted">{t('ask.hint')}</p>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="primary" loading={sending} disabled={!body.trim()}>
          {t('ask.send')}
        </Button>
        <Button size="sm" variant="ghost" onClick={onDone}>
          {reviewMessages.t('cancel')}
        </Button>
      </div>
    </form>
  );
}

export function useLineTalk(input: { reviewId: Id; version: number; questions: readonly ReviewQuestion[]; agentName: string; open: boolean }): LineTalk {
  const { reviewId, version, questions, agentName, open } = input;
  const ask = useAskQuestion(reviewId, version);
  return {
    questions,
    askLabel: t('ask.now'),
    askHint: t('ask.hint'),
    canAsk: open,
    render: (question) => <QuestionCard key={question.id} question={question} agentName={agentName} />,
    ask: (range, body) =>
      ask.mutateAsync({ ...range, body, requestId: crypto.randomUUID() }).then(
        () => true,
        (err: unknown) => {
          toast.error(t('ask.failed'), { description: errorMessage(err) });
          return false;
        },
      ),
  };
}
