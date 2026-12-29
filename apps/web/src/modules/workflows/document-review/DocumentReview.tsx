import type { DocumentChange, DocumentChangeKind, DocumentReview } from '@hive/contracts';
import { Badge, Disclosure, Markdown, type BadgeTone } from '@/ui';
import { documentReviewMessages } from './messages';

const { t } = documentReviewMessages;

const HEADING = 'text-base font-semibold';
const PLAIN = 'text-sm [overflow-wrap:anywhere] whitespace-pre-wrap';
const CHANGE_TONE: Record<DocumentChangeKind, BadgeTone> = { added: 'success', changed: 'info', removed: 'neutral' };

function Change({ change }: { change: DocumentChange }) {
  return (
    <li className="space-y-1 border-t border-line py-2.5 first:border-t-0" data-testid="document-change">
      <p className="flex items-center gap-2">
        <Badge tone={CHANGE_TONE[change.kind]}>{t(`change.${change.kind}`)}</Badge>
        <span className="font-mono text-xs text-muted">{change.id}</span>
      </p>
      <p className={PLAIN}>{change.text}</p>
      {change.before !== null && <p className={`${PLAIN} text-muted`}>{t('since.before', { text: change.before })}</p>}
    </li>
  );
}

export function WhatChanged({ since }: { since: DocumentReview['since'] }) {
  if (!since) return null;
  return (
    <section aria-label={t('since.title', { version: since.version })} className="space-y-2">
      <h3 className={HEADING}>{t('since.title', { version: since.version })}</h3>
      {since.decision === 'reject' && since.comment && (
        <div className="space-y-1">
          <p className="text-sm text-muted">{t('since.sentBack')}</p>
          <blockquote className={`rounded-xl border border-line px-4 py-3 ${PLAIN}`}>{since.comment}</blockquote>
        </div>
      )}
      {since.changes.length === 0 ? (
        <p className="text-sm text-muted">{t('since.none')}</p>
      ) : (
        <ul>
          {since.changes.map((change) => (
            <Change key={`${change.kind}:${change.id}`} change={change} />
          ))}
        </ul>
      )}
    </section>
  );
}

export function HowWeKnow({ criteria }: { criteria: DocumentReview['criteria'] }) {
  return (
    <section aria-label={t('criteria.title')} className="space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h3 className={HEADING}>{t('criteria.title')}</h3>
        {criteria.length > 0 && <span className="text-sm text-muted">{t('criteria.count', { count: criteria.length })}</span>}
      </div>
      {criteria.length === 0 ? (
        <p className="text-sm text-muted">{t('criteria.none')}</p>
      ) : (
        <ul>
          {criteria.map((c) => (
            <li key={c.key} className="border-t border-line py-2.5 first:border-t-0" data-testid="document-criterion">
              <p className={PLAIN}>
                <span className="mr-1.5 font-mono text-xs text-muted">{c.id}</span>
                {c.text}
              </p>
              {c.ciCheck && <p className="text-small text-muted">{t('criteria.ci', { name: c.ciCheck })}</p>}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function WholeDocument({ review }: { review: DocumentReview }) {
  return (
    <Disclosure title={t('document.title')} summary={t('version', { title: review.title, version: review.version })}>
      <Markdown>{review.body}</Markdown>
    </Disclosure>
  );
}
