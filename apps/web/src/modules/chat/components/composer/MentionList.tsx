import { Fragment } from 'react';
import { Avatar, cn, StatusMark } from '@/ui';
import { MENTION_GROUP_LABEL, type MentionCandidate } from '../../mentions';
import { chatComponentMessages } from '../messages';

const { t: tr } = chatComponentMessages;

export function MentionList({ options, activeIdx, onHover, onChoose }: { options: MentionCandidate[]; activeIdx: number; onHover: (i: number) => void; onChoose: (c: MentionCandidate) => void }) {
  return (
    <div
      role="listbox"
      aria-label={tr('composer.mentionList')}
      className="absolute bottom-full left-0 z-20 mb-2 w-full max-w-sm animate-pop-in rounded-xl border border-border bg-surface p-1 shadow-pop"
    >
      {options.map((c, i) => (
        <Fragment key={`${c.kind}:${c.id}`}>
          {c.kind !== options[i - 1]?.kind && (
            <div role="presentation" className={cn('px-2.5 pb-1 text-xs font-medium text-subtle', i === 0 ? 'pt-1.5' : 'mt-1 border-t border-border pt-2')}>
              {MENTION_GROUP_LABEL[c.kind]}
            </div>
          )}
          <button
            type="button"
            role="option"
            aria-selected={i === activeIdx}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHover(i)}
            onClick={() => onChoose(c)}
            className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm', i === activeIdx && 'bg-surface-2')}
          >
            <Avatar name={c.name} src={c.avatar} slug={c.kind === 'agent' ? c.hint : null} size="xs" kind={c.kind === 'user' ? 'user' : 'agent'} />
            <span className="flex min-w-0 flex-1 items-center gap-1.5">
              <span className="min-w-0 truncate font-medium">{c.name}</span>
              <StatusMark status={c.status} />
            </span>
            <span className="truncate text-xs text-subtle">{c.kind === 'user' ? c.hint : `@${c.hint}`}</span>
          </button>
        </Fragment>
      ))}
    </div>
  );
}
