import type { WidgetId } from './logic';

export interface HomeLayout {
  top: WidgetId[];
  main: WidgetId[];
}

export function homeLayout(ids: readonly WidgetId[]): HomeLayout {
  return { top: ids.filter((id) => id === 'ask'), main: ids.filter((id) => id !== 'ask') };
}
