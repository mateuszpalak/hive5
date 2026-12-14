import { ExternalLink } from 'lucide-react';
import { ModuleSlot } from '@/lib/slots';
import { Badge, Button, Collapse } from '@/ui';
import type { IslandNotice, NoticeSlotProps } from '../../module-api';
import { dismissNotice } from './store';
import { noticeMessages } from './messages';
import { timeLabel } from './notice-kinds';
import type { NoticeIslandModel } from './use-notice-island';

interface BodyProps {
  model: NoticeIslandModel;
  notice: IslandNotice;
  slotProps: NoticeSlotProps;
}

export function NoticeIslandBody({ model, notice, slotProps }: BodyProps) {
  const { open, bodyId, refs, openSource } = model;
  return (
    <Collapse open={open}>
      <div
        ref={refs.bodyRef}
        id={bodyId}
        tabIndex={-1}
        aria-label={notice.title}
        className="max-h-[min(32rem,calc(100dvh-6rem))] overflow-y-auto border-t border-line p-3 text-ink outline-none scrollbar-thin"
      >
        <div className="mb-2 flex items-start gap-2">
          <p className="min-w-0 flex-1 text-sm leading-5 font-semibold text-balance break-words text-fg">{notice.title}</p>
          <time dateTime={notice.createdAt} className="shrink-0 pt-px text-xs text-muted tabular-nums">
            {timeLabel(notice.createdAt)}
          </time>
        </div>
        {notice.sticky && (
          <Badge tone="waiting" className="mb-2 group-has-[[data-notice-replaces-body]]/notice:hidden">
            {noticeMessages.t('waiting')}
          </Badge>
        )}
        {notice.body && <p className="mb-3 line-clamp-4 text-sm break-words whitespace-pre-line text-fg group-has-[[data-notice-replaces-body]]/notice:hidden">{notice.body}</p>}
        <div className="space-y-2 empty:hidden">
          <ModuleSlot name="notice.actions" props={slotProps} />
        </div>
        <div className="mt-3 flex items-center gap-2 border-t border-line pt-2.5">
          {notice.link && (
            <Button size="sm" variant="outline" icon={<ExternalLink className="size-4" />} onClick={openSource}>
              {noticeMessages.t('open')}
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={() => dismissNotice(notice.key)}>
            {notice.sticky ? noticeMessages.t('later') : noticeMessages.t('hide')}
          </Button>
          <span className="ml-auto text-xs text-subtle pointer-coarse:hidden">{noticeMessages.t('escCollapses')}</span>
        </div>
      </div>
    </Collapse>
  );
}
