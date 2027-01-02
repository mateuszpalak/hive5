import { useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { UserSearch } from 'lucide-react';
import { errorMessage, isRunTerminal, type KeyChangeNote, type ResultReview, type ReviewOpinion } from '@hive/contracts';
import { Avatar, Button, Dialog, Markdown, Select, toast } from '@/ui';
import { useAgents } from '../../api';
import { VersionModels } from '../CodeReview';
import { reviewMessages } from '../messages';
import { reviewPageMessages } from './page.messages';
import { runLinkClass } from './Questions';
import { useAskOpinion } from './talk-api';
import { reviewTalkMessages } from './talk.messages';

const { t } = reviewTalkMessages;

function AskAgentDialog({ review, open, onClose }: { review: ResultReview; open: boolean; onClose: () => void }) {
  const agents = useAgents();
  const others = (agents.data ?? []).filter((a) => a.id !== review.agentId);
  const [picked, setPicked] = useState<string | null>(null);
  const suggested = others.find((a) => /review/i.test(`${a.slug} ${a.name}`)) ?? others[0];
  const agentId = picked ?? suggested?.id ?? '';
  const ask = useAskOpinion(review.id, review.latestVersion);
  const id = useId();
  const submit = () => ask.mutate({ agentId, requestId: crypto.randomUUID() }, { onSuccess: onClose, onError: (err) => toast.error(t('opinion.failed'), { description: errorMessage(err) }) });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('opinion.title')}
      description={t('opinion.hint')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {reviewMessages.t('cancel')}
          </Button>
          <Button variant="primary" disabled={!agentId} loading={ask.isPending} onClick={submit}>
            {t('opinion.go')}
          </Button>
        </>
      }
    >
      {agents.isSuccess && others.length === 0 ? (
        <p className="text-sm text-muted">{t('opinion.noAgents')}</p>
      ) : (
        <div className="space-y-1.5">
          <label htmlFor={id} className="block text-sm font-medium">
            {t('opinion.pick')}
          </label>
          <Select id={id} value={agentId} onChange={(e) => setPicked(e.target.value)}>
            {others.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        </div>
      )}
    </Dialog>
  );
}

function OpinionCard({ opinion: o }: { opinion: ReviewOpinion }) {
  const agent = useAgents().data?.find((a) => a.id === o.agentId);
  const done = o.status === 'succeeded';
  const state = isRunTerminal(o.status) ? 'opinion.stopped' : 'opinion.checking';
  return (
    <li className="flex gap-3 px-4 py-3 text-sm" data-testid="review-opinion">
      <Avatar kind="agent" name={o.agentName} src={agent?.avatar ?? null} slug={agent?.slug ?? null} size="sm" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-baseline gap-x-2">
          <span className="font-medium">{done ? o.agentName : t(state, { agent: o.agentName })}</span>
          <Link to="/agents/runs/$runId" params={{ runId: o.runId }} className={runLinkClass}>
            {t('ask.open')}
          </Link>
        </p>
        {done && o.summary && <Markdown>{o.summary}</Markdown>}
        {done && <p className="text-muted">{o.added > 0 ? t('opinion.added', { count: o.added }) : o.elsewhere.length === 0 && t('opinion.nothing')}</p>}
        {o.elsewhere.length > 0 && (
          <div>
            <p className="text-muted">{t('opinion.elsewhere')}</p>
            <ul className="list-disc space-y-0.5 pl-5">
              {o.elsewhere.map((f, i) => (
                <li key={i}>{[f.title, f.body].filter(Boolean).join('. ')}</li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </li>
  );
}

export function SecondOpinion({ review, opinions, canAsk }: { review: ResultReview; opinions: readonly ReviewOpinion[]; canAsk: boolean }) {
  const [asking, setAsking] = useState(false);
  const latest = review.versions.at(-1);
  if (!latest) return null;
  const fromWorkflow = Boolean(latest.reviewers?.length);
  return (
    <section aria-label={reviewPageMessages.t('opinion.title')} className="space-y-2">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="flex-1 text-base font-semibold">{reviewPageMessages.t('opinion.title')}</h2>
        {canAsk && (
          <Button size="sm" variant="outline" icon={<UserSearch className="size-4" />} onClick={() => setAsking(true)}>
            {t(opinions.length ? 'opinion.again' : 'opinion.button')}
          </Button>
        )}
      </div>
      {fromWorkflow && <VersionModels version={latest} showAuthor={false} />}
      {!fromWorkflow && opinions.length === 0 && <p className="text-sm text-muted">{reviewPageMessages.t('opinion.none')}</p>}
      {opinions.length > 0 && (
        <ul className="divide-y divide-line rounded-xl border border-line">
          {opinions.map((o) => (
            <OpinionCard key={o.id} opinion={o} />
          ))}
        </ul>
      )}
      {asking && <AskAgentDialog review={review} open onClose={() => setAsking(false)} />}
    </section>
  );
}

export function KeyChangeNotes({ notes }: { notes: readonly KeyChangeNote[] }) {
  if (!notes.length) return null;
  return (
    <ul className="space-y-1.5">
      {notes.map((note, i) => (
        <li key={i} className="text-sm" data-testid="key-change-note">
          <p>
            <span className="font-medium">{note.title}</span>{' '}
            <span className="text-muted">{[t('note.from', { agent: note.agentName }), note.line === null ? null : t('note.line', { line: note.line })].filter(Boolean).join(', ')}</span>
          </p>
          {note.body && <p className="text-muted">{note.body}</p>}
        </li>
      ))}
    </ul>
  );
}
