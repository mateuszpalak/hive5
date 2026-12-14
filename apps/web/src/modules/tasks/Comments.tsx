import { useState } from 'react';
import { useSession } from '@/shell';
import { Avatar, Badge, Button, shortcutTooltip, Textarea, cn } from '@/ui';
import { useCommentMutations } from './api';
import { CommentBody } from './CommentBody';
import { relativeTime } from './format';
import { ActorAvatar, actorDisplayName, useActorLookup } from './parts';
import type { TaskComment } from './types';
import { tasksMessages } from './messages';

const { t } = tasksMessages;

export function Comments({ taskId, comments }: { taskId: string; comments: TaskComment[] }) {
  const { user } = useSession();
  const { add, edit, remove } = useCommentMutations(taskId);
  const lookup = useActorLookup();
  const [body, setBody] = useState('');
  const [editing, setEditing] = useState<{ id: string; body: string } | null>(null);

  const submit = () => {
    const text = body.trim();
    if (!text) return;
    add.mutate(text, { onSuccess: () => setBody('') });
  };

  return (
    <div className="space-y-4">
      {comments.length === 0 && <p className="text-sm text-subtle">{t('noComments')}</p>}
      <ul className="space-y-3">
        {comments.map((c) => {
          const mine = c.author.kind === 'user' && c.author.id === user.id;
          const external = typeof c.metadata['author'] === 'string' ? (c.metadata['author'] as string) : null;
          const name = external ?? actorDisplayName(c.author, lookup);
          const isEditing = editing?.id === c.id;
          return (
            <li key={c.id} className={cn('group/comment flex gap-2.5', mine && 'flex-row-reverse')}>
              {!mine && (external ? <Avatar name={external} size="sm" /> : <ActorAvatar actor={c.author} size="sm" />)}
              <div className={cn('flex min-w-0 flex-col', mine ? 'max-w-[85%] items-end' : 'flex-1 items-start', isEditing && 'w-full max-w-none')}>
                <div className={cn('flex flex-wrap items-baseline gap-x-2 text-xs', mine && 'justify-end')}>
                  <span className={cn('font-medium text-ink', mine && 'sr-only')}>{name}</span>
                  {c.metadata['source'] === 'linear' && <Badge tone="tag">Linear</Badge>}
                  <span className="font-mono text-subtle">{relativeTime(c.createdAt)}</span>
                  {c.editedAt && <span className="text-subtle">({t('edited')})</span>}
                  {mine && !isEditing && (
                    <span className="flex gap-2 transition-opacity duration-(--motion-exit) pointer-fine:opacity-0 pointer-fine:group-focus-within/comment:opacity-100 pointer-fine:group-hover/comment:opacity-100 motion-reduce:transition-none">
                      <button type="button" className="text-subtle hover:text-fg" onClick={() => setEditing({ id: c.id, body: c.body })}>
                        {t('edit')}
                      </button>
                      <button type="button" className="text-subtle hover:text-danger" onClick={() => remove.mutate(c.id)}>
                        {t('delete')}
                      </button>
                    </span>
                  )}
                </div>
                {isEditing ? (
                  <div className="mt-1 w-full space-y-2">
                    <Textarea value={editing.body} onChange={(e) => setEditing({ id: c.id, body: e.target.value })} rows={3} autoFocus />
                    <div className="flex justify-end gap-2">
                      <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                        {t('cancel')}
                      </Button>
                      <Button size="sm" variant="primary" loading={edit.isPending} onClick={() => edit.mutate({ id: c.id, body: editing.body }, { onSuccess: () => setEditing(null) })}>
                        {t('save')}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <CommentBody comment={c} mine={mine} />
                )}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="rounded-xl border border-line-strong bg-bg transition-colors duration-(--motion-normal) focus-within:border-honey focus-within:shadow-ring-honey motion-reduce:transition-none">
        <Textarea
          value={body}
          onChange={(e) => setBody(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              submit();
            }
          }}
          rows={2}
          placeholder={t('writeAComment')}
          aria-label={t('newComment')}
          className="min-h-14 resize-none rounded-xl border-0 bg-transparent px-3 pt-2.5 pb-0 shadow-none focus:shadow-none focus:ring-0"
        />
        <div className="flex justify-end px-2 pb-2">
          <Button variant="primary" size="sm" onClick={submit} loading={add.isPending} disabled={!body.trim()} title={shortcutTooltip(t('comment'), 'mod+enter')}>
            {t('comment')}
          </Button>
        </div>
      </div>
    </div>
  );
}
