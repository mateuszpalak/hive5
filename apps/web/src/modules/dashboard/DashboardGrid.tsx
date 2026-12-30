import type { ReactNode } from 'react';
import { homeLayout } from './home-layout';
import { HOME_COLUMN } from './layout';
import type { ResolvedWidget, WidgetId } from './logic';
import { cn } from '@/ui';

type Render = (id: WidgetId) => ReactNode;

export function DashboardGrid({ widgets, render, lead, leadAfterNeeds = false, after }: { widgets: ResolvedWidget[]; render: Render; lead?: ReactNode; leadAfterNeeds?: boolean; after?: ReactNode }) {
  const { top, main } = homeLayout(widgets.filter((w) => w.visible).map((w) => w.id));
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
  return (
    <div className={cn(HOME_COLUMN, 'flex flex-col gap-8')}>
      {top.map(cell)}
      {[...main.slice(0, needsAt).map(cell), leadCell, ...main.slice(needsAt).map(cell)]}
      {after}
    </div>
  );
}
