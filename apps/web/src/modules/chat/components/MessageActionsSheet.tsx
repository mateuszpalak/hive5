import { useState, type ReactNode } from 'react';
import { SmilePlus } from 'lucide-react';
import { cn, Dialog, type MenuItem } from '@/ui';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

export interface MessageActionsSheetProps {
  open: boolean;
  onClose: () => void;
  /** who wrote it and the start of the text, so the sheet says which message it is about */
  summary: string;
  /** quick reactions in the first row (empty: the person cannot react) */
  quickReactions: string[];
  /** the whole emoji set behind "Add reaction" */
  allReactions: string[];
  /** emojis I already reacted with (shown pressed) */
  mine: string[];
  onReact: (emoji: string) => void;
  /** controls before the reactions (the private 👍 / 👎 on an agent reply) */
  lead?: ReactNode;
  items: MenuItem[];
}

/**
 * The message's reactions and actions on touch screens, where there is no hover toolbar: a sheet
 * from the bottom edge (the `Dialog` sheet), opened by a long press or the "Message actions"
 * button that screen readers and keyboards reach.
 */
export function MessageActionsSheet({ open, onClose, summary, quickReactions, allReactions, mine, onReact, lead, items }: MessageActionsSheetProps) {
  const [all, setAll] = useState(false);
  const close = () => {
    setAll(false);
    onClose();
  };
  const react = (emoji: string) => {
    onReact(emoji);
    close();
  };
  const emoji = (e: string) => (
    <button
      key={e}
      type="button"
      aria-label={tr('message.reaction', { emoji: e })}
      aria-pressed={mine.includes(e)}
      onClick={() => react(e)}
      className={cn(
        'grid size-control-md shrink-0 place-items-center rounded-xl text-xl transition-colors focus-visible:outline-2 focus-visible:outline-accent',
        mine.includes(e) ? 'bg-accent-soft ring-1 ring-accent/60 dark:bg-accent/15' : 'hover:bg-surface-2 active:bg-surface-2',
      )}
    >
      {e}
    </button>
  );
  return (
    <Dialog open={open} onClose={close} title={tr('message.actions')} description={<span className="line-clamp-2 break-words">{summary}</span>} size="sm">
      {(lead || quickReactions.length > 0) && (
        <div role="group" aria-label={tr('message.reactions')} className="-mx-1 mb-2 flex flex-wrap items-center gap-1">
          {lead}
          {lead && quickReactions.length > 0 && <span className="mx-0.5 h-6 w-px bg-border" aria-hidden />}
          {quickReactions.map(emoji)}
          {quickReactions.length > 0 && (
            <button
              type="button"
              aria-expanded={all}
              aria-label={tr('message.addReaction')}
              onClick={() => setAll((v) => !v)}
              className={cn(
                'grid size-control-md shrink-0 place-items-center rounded-xl text-muted transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent',
                all && 'bg-surface-2 text-fg',
              )}
            >
              <SmilePlus className="size-5" aria-hidden />
            </button>
          )}
        </div>
      )}
      {all && (
        <div role="group" aria-label={tr('message.pickReaction')} className="-mx-1 mb-2 grid grid-cols-[repeat(auto-fill,minmax(2.5rem,1fr))] gap-1 rounded-xl bg-surface-2 p-1">
          {allReactions.map(emoji)}
        </div>
      )}
      <ul className="-mx-2">
        {items.map((it, i) => {
          if (it.type === 'separator') return <li key={`sep-${i}`} role="separator" className="mx-3 my-1 h-px bg-border" />;
          if (it.type === 'label') {
            return (
              <li key={`label-${i}`} className="px-3 pt-2 pb-1 text-xs font-medium text-subtle">
                {it.label}
              </li>
            );
          }
          return (
            <li key={i}>
              <button
                type="button"
                disabled={it.disabled}
                onClick={() => {
                  close();
                  // after the sheet gave focus back, so an editor or a dialog the action opens keeps it
                  setTimeout(it.onSelect, 0);
                }}
                className={cn(
                  'flex min-h-control-lg w-full items-center gap-3 rounded-xl px-3 text-left text-[15px] transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 [&_svg]:size-5 [&_svg]:shrink-0',
                  it.danger ? 'text-danger' : 'text-fg [&_svg]:text-muted',
                )}
              >
                {it.icon}
                <span className="min-w-0 flex-1">{it.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
