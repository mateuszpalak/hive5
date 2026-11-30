import { Hourglass } from 'lucide-react';
import type { Id } from '@hive/contracts';
import type { NameLookup } from '../format';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/** "Ala is typing…" / "Ala and Bob are typing…" / "Several people are typing…": always reserves its height. */
export function typingText(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return tr('typing.one', { name: names[0]! });
  if (names.length === 2) return tr('typing.two', { a: names[0]!, b: names[1]! });
  return tr('typing.many');
}

/** idea F4: an agent collecting a burst of messages before it answers them in one turn. */
export function batchingText(agentNames: string[]): string {
  const names = [...new Set(agentNames)];
  if (names.length === 0) return '';
  if (names.length === 1) return tr('batching.one', { name: names[0]! });
  if (names.length === 2) return tr('batching.two', { a: names[0]!, b: names[1]! });
  return tr('batching.many');
}

export function TypingLine({ entries, lookup, waiting = [] }: { entries: readonly { userId: Id }[]; lookup: NameLookup; waiting?: readonly { agentId: Id }[] }) {
  const text = typingText(entries.map((e) => lookup.userName(e.userId)));
  const wait = batchingText(waiting.map((w) => lookup.agentName(w.agentId)));
  return (
    <div className="flex h-5 min-w-0 items-center gap-3 truncate px-1 text-xs text-muted" aria-live="polite">
      {text && (
        <span className="inline-flex min-w-0 items-center gap-1.5">
          <span className="inline-flex gap-0.5" aria-hidden>
            <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
            <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
            <span className="size-1 animate-bounce rounded-full bg-current" />
          </span>
          <span className="truncate">{text}</span>
        </span>
      )}
      {wait && (
        <span className="inline-flex min-w-0 items-center gap-1.5" title={tr('batching.title')}>
          <Hourglass className="size-3 shrink-0" aria-hidden />
          <span className="truncate">{wait}</span>
        </span>
      )}
    </div>
  );
}
