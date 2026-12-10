import type { ReactNode } from 'react';
import { ChevronLeft, ChevronRight, ChevronUp, Hand, X } from 'lucide-react';
import { ModuleSlot } from '@/lib/slots';
import { cn, CountBadge } from '@/ui';
import type { IslandNotice, NoticeSlotProps } from '../../module-api';
import { dismissNotice, stepNotice } from './store';
import { noticeMessages } from './messages';
import { NOTICE_ICON, NOTICE_KIND_LABEL } from './notice-kinds';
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
    <div className="on-chrome flex h-10 shrink-0 items-center gap-1 pr-1">
      <button
        ref={refs.pillRef}
        type="button"
        aria-expanded={open}
        aria-controls={open ? bodyId : undefined}
        title={open ? noticeMessages.t('collapse') : noticeMessages.t('expand')}
        onClick={() => (mode === 'open' ? collapse(true) : openCard())}
        className="flex h-full min-w-0 flex-1 items-center gap-2.5 rounded-[20px] pr-2 pl-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <span className="relative grid size-7 shrink-0 place-items-center">
          <span className="peer grid place-items-center empty:hidden">
            <ModuleSlot name="notice.avatar" props={slotProps} />
          </span>
          <span aria-hidden className="hidden size-7 place-items-center rounded-full bg-sidebar-active text-sidebar-fg peer-empty:grid">
            <Icon className="size-4" />
          </span>
        </span>
        <span key={notice.key} id={titleId} className="min-w-0 flex-1 animate-fade-in truncate text-sm leading-5">
          {open ? (
            <>
              <span className="font-medium text-white">{NOTICE_KIND_LABEL[notice.kind]}</span>
              <span className="sr-only">: {notice.title}</span>
            </>
          ) : (
            <>
              <span className="sr-only">{NOTICE_KIND_LABEL[notice.kind]}: </span>
              <span className="font-medium text-white">{notice.title}</span>
            </>
          )}
          {!open && notice.body && <span className="text-sidebar-muted"> · {notice.body}</span>}
        </span>
        {notice.sticky && <Hand className="size-4 shrink-0 text-accent" aria-label={noticeMessages.t('waiting')} role="img" />}
        {!open && count > 1 && <CountBadge count={count} className="shadow-none" />}
        {!open && count > 1 && <span className="sr-only">{noticeMessages.t('queued', { count })}</span>}
      </button>
      {open && count > 1 && (
        <div className="flex shrink-0 items-center" role="group" aria-label={noticeMessages.t('queue')}>
          <IslandIconButton label={noticeMessages.t('prev')} onClick={() => stepNotice(-1)}>
            <ChevronLeft />
          </IslandIconButton>
          <span className="min-w-9 text-center text-xs text-sidebar-muted tabular-nums" aria-live="off">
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
        'grid size-control-sm shrink-0 place-items-center rounded-full text-sidebar-muted transition-colors [&>svg]:size-4',
        'hover:bg-sidebar-hover hover:text-white focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        className,
      )}
    >
      {children}
    </button>
  );
}
