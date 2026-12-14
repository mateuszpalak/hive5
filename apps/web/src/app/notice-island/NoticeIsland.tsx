import { cn } from '@/ui';
import type { NoticeSlotProps } from '../../module-api';
import { dismissNotice } from './store';
import { noticeMessages } from './messages';
import { NoticeIslandBody } from './NoticeIslandBody';
import { NoticeIslandHeader } from './NoticeIslandHeader';
import { useNoticeIsland } from './use-notice-island';

export { NOTICE_SHORTCUT } from './use-notice-island';

export function NoticeIsland() {
  const model = useNoticeIsland();
  const { state, liveNotice, island, notice, mode, open, refs, titleId, handlers } = model;
  const slotProps: NoticeSlotProps | null = notice ? { notice, onResolved: () => dismissNotice(notice.key) } : null;

  return (
    <>
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {state.announce && <span key={state.announce.seq}>{noticeMessages.t('announce', { text: state.announce.text })}</span>}
      </div>
      {notice && slotProps && (
        <div ref={island.ref} inert={!liveNotice} className="notice-island-anchor pointer-events-none fixed inset-x-2 z-[45] flex justify-center md:inset-x-0">
          <section
            ref={refs.rootRef}
            data-state={island.state}
            aria-labelledby={titleId}
            data-notice-island={mode}
            data-notice-kind={notice.kind}
            onKeyDown={handlers.onKeyDown}
            onPointerEnter={handlers.onPointerEnter}
            onPointerLeave={handlers.onPointerLeave}
            onFocus={handlers.onFocus}
            onBlur={handlers.onBlur}
            className={cn(
              'group/notice notice-island pointer-events-auto relative flex w-full flex-col overflow-hidden border border-line-strong bg-island text-ink shadow-float transition-[width,border-radius] duration-200 ease-(--ease-out-pop) motion-reduce:transition-none',
              open ? 'rounded-2xl md:w-[min(28rem,calc(100vw-2rem))]' : 'rounded-2xl md:w-auto md:max-w-[min(26rem,calc(100vw-2rem))] md:rounded-full',
            )}
          >
            <NoticeIslandHeader model={model} notice={notice} slotProps={slotProps} />
            <NoticeIslandBody model={model} notice={notice} slotProps={slotProps} />
          </section>
        </div>
      )}
    </>
  );
}
