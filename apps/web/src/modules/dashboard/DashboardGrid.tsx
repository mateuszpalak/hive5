import type { ReactNode } from 'react';
import { cn } from '@/ui';
import { widgetSpans, type ResolvedWidget, type WidgetId, type WidgetSpan } from './logic';

type Render = (id: WidgetId) => ReactNode;

const spanClass = (span: WidgetSpan) => (span === 'full' ? 'lg:col-span-2' : '');

/**
 * The dashboard's widget grid (read-only): the visible widgets in the saved order, a lone half-width
 * widget stretched to the full row. Which widgets show and in what order is set in the right
 * sidebar's "Customize the dashboard" (PLQ-443, `CustomizePanel.tsx`).
 */
export function DashboardGrid({ widgets, render, after }: { widgets: ResolvedWidget[]; render: Render; after?: ReactNode }) {
  const visible = widgets.filter((w) => w.visible);
  const spans = widgetSpans(visible.map((w) => w.id));
  return (
    // flat sections on the content plane (D68, D69): air between them instead of card edges
    <div className="mx-auto grid max-w-6xl gap-x-8 gap-y-8 sm:gap-y-10 lg:grid-cols-2">
      {visible.map((w, i) => (
        <div key={w.id} className={cn('min-w-0', spanClass(spans[i]!))}>
          {render(w.id)}
        </div>
      ))}
      {after}
    </div>
  );
}
