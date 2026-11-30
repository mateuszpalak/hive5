import { Fragment, useEffect, useRef } from 'react';
import { cn } from '@/ui';
import { SLASH_GROUP_LABEL, type SlashCommand } from '../slash';
import { chatComponentMessages } from './messages';

const { t: tr } = chatComponentMessages;

/** List of "/" commands above the composer (keyboard handled by the composer). */
export function SlashMenu({ options, activeIdx, onHover, onChoose }: { options: SlashCommand[]; activeIdx: number; onHover: (i: number) => void; onChoose: (c: SlashCommand) => void }) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-idx="${activeIdx}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIdx]);

  return (
    <div
      ref={list}
      role="listbox"
      id="composer-slash-menu"
      aria-label={tr('slash.label')}
      className="absolute bottom-full left-0 z-20 mb-2 max-h-80 w-full max-w-md animate-pop-in overflow-y-auto rounded-xl border border-border bg-surface p-1 shadow-pop scrollbar-thin"
    >
      {options.map((c, i) => (
        <Fragment key={`${c.group}:${c.name}:${c.insert?.mention?.id ?? ''}`}>
          {c.group !== options[i - 1]?.group && (
            <div role="presentation" className={cn('px-2.5 pb-1 text-xs font-medium text-subtle', i === 0 ? 'pt-1.5' : 'mt-1 border-t border-border pt-2')}>
              {SLASH_GROUP_LABEL[c.group]}
            </div>
          )}
          <button
            type="button"
            role="option"
            id={`composer-slash-${i}`}
            data-idx={i}
            aria-selected={i === activeIdx}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(i)}
            onClick={() => onChoose(c)}
            className={cn('flex w-full items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-left text-sm', i === activeIdx && 'bg-surface-2')}
          >
            <span className="grid size-6 shrink-0 place-items-center rounded-md bg-surface-2 text-muted [&_svg]:size-3.5" aria-hidden>
              {c.icon}
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className="font-mono text-[13px] font-medium text-fg">/{c.name}</span>
                <span className="truncate text-xs text-muted">{c.title}</span>
              </span>
              <span className="block truncate text-xs text-subtle">{c.description}</span>
            </span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}
