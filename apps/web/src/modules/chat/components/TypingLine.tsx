import type { Id } from '@hive/contracts';
import type { NameLookup } from '../format';

/** "Ala pisze…" / "Ala i Bob piszą…" / "Kilka osób pisze…" — always reserves its height. */
export function typingText(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} pisze…`;
  if (names.length === 2) return `${names[0]} i ${names[1]} piszą…`;
  return 'Kilka osób pisze…';
}

export function TypingLine({ entries, lookup }: { entries: readonly { userId: Id }[]; lookup: NameLookup }) {
  const text = typingText(entries.map((e) => lookup.userName(e.userId)));
  return (
    <div className="h-5 truncate px-1 text-xs text-muted" aria-live="polite">
      {text && (
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-flex gap-0.5" aria-hidden>
            <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:-0.3s]" />
            <span className="size-1 animate-bounce rounded-full bg-current [animation-delay:-0.15s]" />
            <span className="size-1 animate-bounce rounded-full bg-current" />
          </span>
          {text}
        </span>
      )}
    </div>
  );
}
