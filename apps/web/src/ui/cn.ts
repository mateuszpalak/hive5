import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * the control-height ruler (styles.css `--control-sm|md|lg|field`) is spacing, so `h-control-md` and
 * `h-8` conflict; `text-2xs` is a font size (D68), not a text colour
 */
const twMerge = extendTailwindMerge({ extend: { theme: { spacing: ['control-sm', 'control-md', 'control-lg', 'control-field'], text: ['2xs'] } } });

/** Merge class names; later Tailwind classes win (`cn('px-2', cond && 'px-4')`). */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
