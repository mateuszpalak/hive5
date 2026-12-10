export type PageWidth = 'narrow' | 'medium' | 'wide' | 'full';

export const PAGE_WIDTH: Record<PageWidth, string> = {
  narrow: 'max-w-3xl',
  medium: 'max-w-5xl',
  wide: 'max-w-6xl',
  full: '',
};
