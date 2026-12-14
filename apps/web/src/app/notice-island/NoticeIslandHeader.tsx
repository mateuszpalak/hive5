import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ChevronUp, X } from 'lucide-react';
import { ModuleSlot } from '@/lib/slots';
import { cn, CountBadge } from '@/ui';
import type { IslandNotice, NoticeSlotProps } from '../../module-api';
import { dismissNotice, stepNotice } from './store';
import { noticeMessages } from './messages';
import { NOTICE_ICON, NOTICE_KIND_LABEL, timeLabel } from './notice-kinds';
import type { NoticeIslandModel } from './use-notice-island';

interface HeaderProps {
  model: NoticeIslandModel;
  notice: IslandNotice;
  slotProps: NoticeSlotProps;
}

export function NoticeIslandHeader({ model, notice, slotProps }: HeaderProps) {
  const { open, count, index, mode, bodyId, titleId, refs, collapse, openCard } = model;
  const Icon = NOTICE_ICON[notice.kind];
  return (
    <div className={cn('flex shrink-0 items-center gap-1 pr-1', open ? 'h-10' : 'h-11 md:h-[30px]')}>
      <button
        ref={refs.pillRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        title={open ? noticeMessages.t('collapse') : noticeMessages.t('expand')}
        onClick={() => (mode === 'open' ? collapse(true) : openCard())}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-full pr-1 pl-3 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {open ? (
          <span className="relative grid size-6 shrink-0 place-items-center">
            <span className="peer grid place-items-center empty:hidden">
              <ModuleSlot name="notice.avatar" props={slotProps} />
            </span>
            <span aria-hidden className="hidden size-6 place-items-center rounded-full bg-selected text-muted peer-empty:grid">
              <Icon className="size-3.5" />
            </span>
          </span>
        ) : (
          <span aria-hidden data-notice-dot className="size-1.5 shrink-0 rounded-full bg-honey" />
        )}
        <span key={notice.key} id={titleId} className="min-w-0 flex-1 animate-fade-in truncate text-sm leading-5 md:text-xs">
          {open ? (
            <>
              <span className="font-medium text-ink">{NOTICE_KIND_LABEL[notice.kind]}</span>
              <span className="sr-only">: {notice.title}</span>
              <time dateTime={notice.createdAt} className="text-muted tabular-nums">
                {' · '}
                {timeLabel(notice.createdAt)}
              </time>
            </>
          ) : (
            <>
              <span className="sr-only">{NOTICE_KIND_LABEL[notice.kind]}: </span>
              <span className="font-medium text-ink">{notice.title}</span>
            </>
          )}
          {!open && notice.body && <span className="text-muted"> · {notice.body}</span>}
        </span>
        {notice.sticky && !open && <span className="sr-only">{noticeMessages.t('waiting')}</span>}
        {!open && count > 1 && <CountBadge count={count} className="shadow-none" />}
        {!open && count > 1 && <span className="sr-only">{noticeMessages.t('queued', { count })}</span>}
        {!open && (
          <span aria-hidden className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-honey px-2.5 text-xs font-medium text-on-honey">
            {notice.sticky ? noticeMessages.t('review') : noticeMessages.t('open')}
          </span>
        )}
      </button>
      {open && count > 1 && (
        <div className="flex shrink-0 items-center" role="group" aria-label={noticeMessages.t('queue')}>
          <IslandIconButton label={noticeMessages.t('prev')} onClick={() => stepNotice(-1)}>
            <ChevronLeft />
          </IslandIconButton>
          <span className="min-w-9 text-center font-mono text-xs text-muted tabular-nums" aria-live="off">
            {index + 1}/{count}
          </span>
          <IslandIconButton label={noticeMessages.t('next')} onClick={() => stepNotice(1)}>
            <ChevronRight />
          </IslandIconButton>
        </div>
      )}
      {open && (
        <>
          <IslandIconButton label={noticeMessages.t('collapseEsc')} onClick={() => collapse(true)} className="max-md:hidden">
            <ChevronUp />
          </IslandIconButton>
          <IslandIconButton label={noticeMessages.t('dismiss')} onClick={() => dismissNotice(notice.key)}>
            <X />
          </IslandIconButton>
        </>
      )}
    </div>
  );
}

function IslandIconButton({ label, onClick, children, className }: { label: string; onClick: () => void; children: ReactNode; className?: string }) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        'grid size-control-sm shrink-0 place-items-center rounded-full text-muted transition-colors [&>svg]:size-4',
        'hover:bg-selected hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        className,
      )}
    >
      {children}
    </button>
  );
}
