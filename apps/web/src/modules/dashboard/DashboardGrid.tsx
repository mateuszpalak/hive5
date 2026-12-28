import type { ReactNode } from 'react';
import { useMediaQuery } from '@/shell';
import { homeLayout } from './home-layout';
import type { ResolvedWidget, WidgetId } from './logic';

type Render = (id: WidgetId) => ReactNode;

export const HOME_WIDE_QUERY = '(min-width: 1024px)';

export function DashboardGrid({ widgets, render, lead, leadAfterNeeds = false, after }: { widgets: ResolvedWidget[]; render: Render; lead?: ReactNode; leadAfterNeeds?: boolean; after?: ReactNode }) {
  const wide = useMediaQuery(HOME_WIDE_QUERY);
  const { top, main, side } = homeLayout(
    widgets.filter((w) => w.visible).map((w) => w.id),
    wide,
  );
  const cell = (id: WidgetId) => (
    <div key={id} className="min-w-0 empty:hidden has-[>:only-child:empty]:hidden" data-widget={id}>
      {render(id)}
    </div>
  );
  const leadCell = lead && (
    <div key="lead" className="min-w-0 empty:hidden" data-home-lead>
      {lead}
    </div>
  );
  const needsAt = leadAfterNeeds ? main.indexOf('decisions') + 1 : 0;
  const column = [...main.slice(0, needsAt).map(cell), leadCell, ...main.slice(needsAt).map(cell)];
  return (
    <div className="flex flex-col gap-7">
      {top.length > 0 && <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">{top.map(cell)}</div>}
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-7 lg:flex-row lg:items-start lg:gap-10">
        <div className="flex min-w-0 flex-1 flex-col gap-7">
          {column}
          {after}
        </div>
        {side.length > 0 && <div className="flex w-full flex-col gap-7 not-has-[>[data-widget]>*>*]:hidden lg:w-75 lg:flex-none">{side.map(cell)}</div>}
      </div>
    </div>
  );
}
