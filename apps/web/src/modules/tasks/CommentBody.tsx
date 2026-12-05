import { ShieldAlert } from 'lucide-react';
import { untrustedCommentMetadata, type UntrustedCommentMetadata } from '@hive/contracts';
import { Markdown, cn } from '@/ui';
import { tasksMessages } from './messages';
import type { TaskComment } from './types';

const { t } = tasksMessages;

/**
 * A comment's body. A result an external tool reported (PLQ-546: Orca) is untrusted data: plain
 * text only (no Markdown, links or images), under a label that says so, in a quiet card instead of a bubble.
 */
export function CommentBody({ comment, mine = false }: { comment: TaskComment; mine?: boolean }) {
  const untrusted = untrustedCommentMetadata(comment.metadata);
  if (untrusted) return <UntrustedBody body={comment.body} meta={untrusted} />;
  return (
    // D70 bubble: radius 18, no stroke, the ink at ~6 % (mine a step stronger); honey is never a bubble fill, an agent's comment included
    <div className={cn('mt-1 max-w-full min-w-0 rounded-[1.125rem] px-3.5 py-2 text-sm break-words', mine ? 'bg-fg/10' : 'bg-fg/6')}>
      <Markdown>{comment.body}</Markdown>
    </div>
  );
}

function UntrustedBody({ body, meta }: { body: string; meta: UntrustedCommentMetadata }) {
  const entries = meta.transcript;
  return (
    <div className="mt-1 w-full space-y-2 card-quiet px-3 py-2 text-sm" data-untrusted="true">
      <p className="flex items-start gap-1.5 text-xs text-muted">
        <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
        <span>{t('untrustedComment', { author: meta.author })}</span>
      </p>
      {meta.agent && meta.state && <p className="text-xs text-subtle">{t('untrustedState', { agent: meta.agent, state: meta.state })}</p>}
      {entries?.length ? (
        <ol className="space-y-2">
          {entries.map((e, i) => (
            <li key={i}>
              <p className="text-xs font-semibold text-muted">{e.role === 'user' ? t('untrustedPrompt') : t('untrustedAgent')}</p>
              <p className="whitespace-pre-wrap break-words text-fg">{e.text}</p>
            </li>
          ))}
        </ol>
      ) : (
        <p className="whitespace-pre-wrap break-words text-fg">{body}</p>
      )}
      {meta.truncated && <p className="text-xs text-subtle">{t('untrustedTruncated', { author: meta.author })}</p>}
    </div>
  );
}
