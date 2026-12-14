import type { WidgetId } from './logic';

export type HomeRegion = 'top' | 'main' | 'side';

export const WIDGET_REGION: Record<WidgetId, HomeRegion> = {
  ask: 'top',
  decisions: 'main',
  recap: 'main',
  counters: 'main',
  activity: 'main',
  reminders: 'main',
  agents: 'side',
  usage: 'side',
  limits: 'side',
};

export interface HomeLayout {
  top: WidgetId[];
  main: WidgetId[];
  side: WidgetId[];
}

export function homeLayout(ids: readonly WidgetId[], wide: boolean): HomeLayout {
  const of = (region: HomeRegion) => ids.filter((id) => WIDGET_REGION[id] === region);
  const top = of('top');
  const main = of('main');
  const side = of('side');
  if (wide) return { top, main, side };
  const lead = [main[0], side[0]].filter((id): id is WidgetId => id !== undefined);
  return { top, main: [...lead, ...main.slice(1), ...side.slice(1)], side: [] };
}
