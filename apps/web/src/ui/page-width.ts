/**
 * How far a page's rows reach: the page header, its tabs, the list toolbar and the content below
 * share one max width, so the title, the tabs, the search and the list start at the same left edge
 * (docs/DESIGN.md "Page header"). `narrow` 3xl (settings, forms, reading), `medium` 5xl, `wide` 6xl
 * (lists and grids, the default), `full` (no limit: file grids, terminals, boards).
 */
export type PageWidth = 'narrow' | 'medium' | 'wide' | 'full';

export const PAGE_WIDTH: Record<PageWidth, string> = {
  narrow: 'max-w-3xl',
  medium: 'max-w-5xl',
  wide: 'max-w-6xl',
  full: '',
};
