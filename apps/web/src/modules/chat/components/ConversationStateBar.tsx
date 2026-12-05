import type { ReactNode } from 'react';

/**
 * The composer's place when there is nothing to write (an archived channel or tab, a public channel
 * I only browse): the quiet inline bar like `ImportedConversationBar` (D70, docs/DESIGN.md "Chat
 * appearance"): a plain icon tile, one line of text, compact actions on the right; no tinted band.
 */
export function ConversationStateBar({ icon, children, actions }: { icon: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <div className="card-quiet flex items-center gap-3 px-3 py-2 text-sm">
      <span className="card-quiet-icon max-sm:hidden" aria-hidden>
        {icon}
      </span>
      <p className="min-w-0 flex-1 text-muted">{children}</p>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
