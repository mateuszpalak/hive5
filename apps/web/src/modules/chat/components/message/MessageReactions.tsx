import type { Id } from '@hive/contracts';
import { cn } from '@/ui';
import type { NameLookup } from '../../format';
import type { ChatMessage } from '../../types';

export function MessageReactions({
  reactions,
  me,
  lookup,
  canWrite,
  onReact,
}: {
  reactions: ChatMessage['reactions'];
  me: Id;
  lookup: NameLookup;
  canWrite: boolean;
  onReact: (emoji: string) => void;
}) {
  return (
    <div className="mt-1 flex flex-wrap gap-1 px-0.5 pointer-coarse:gap-1.5">
      {reactions.map((r) => {
        const reacted = r.userIds.includes(me);
        const who = r.userIds.map((id) => lookup.userName(id)).join(', ');
        return (
          <button
            key={r.emoji}
            type="button"
            disabled={!canWrite}
            title={who}
            onClick={() => onReact(r.emoji)}
            className={cn(
              'relative inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums transition-colors',
              'pointer-coarse:after:absolute pointer-coarse:after:-inset-x-0.5 pointer-coarse:after:-inset-y-2 pointer-coarse:after:content-[""]',
              reacted ? 'border-accent/60 bg-accent-soft text-fg dark:bg-accent/15' : 'border-border-faint bg-hover text-muted hover:border-border hover:text-fg',
            )}
          >
            <span>{r.emoji}</span>
            <span className="font-medium">{r.userIds.length}</span>
          </button>
        );
      })}
    </div>
  );
}
