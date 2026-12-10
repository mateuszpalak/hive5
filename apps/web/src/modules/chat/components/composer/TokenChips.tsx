import { MessageSquareCode, X } from 'lucide-react';
import type { ComposerToken } from '@/shell';
import { chatComponentMessages } from '../messages';

const { t: tr } = chatComponentMessages;

export function TokenChips({ tokens, onRemove }: { tokens: readonly ComposerToken[]; onRemove: (t: ComposerToken) => void }) {
  return (
    <ul aria-label={tr('composer.tokens')} className="mb-1.5 flex flex-wrap gap-1.5 px-1" data-testid="composer-tokens">
      {tokens.map((t) => (
        <li key={t.id} className="flex max-w-full min-w-0 items-center gap-1 rounded-md border border-border bg-surface-2 py-0.5 pr-0.5 pl-2 text-xs" title={t.title}>
          <MessageSquareCode className="size-3.5 shrink-0 text-muted" aria-hidden />
          <span className="min-w-0 truncate font-mono text-[12px]">{t.label}</span>
          <button
            type="button"
            onClick={() => onRemove(t)}
            aria-label={tr('composer.removeToken', { label: t.label })}
            className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-10"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
