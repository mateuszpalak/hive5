import type { MouseEvent } from 'react';
import { useRouter } from '@tanstack/react-router';

export function useSpaLinks(): (e: MouseEvent<HTMLElement>) => void {
  const router = useRouter();
  return (e) => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    const a = (e.target as HTMLElement).closest('a[href]');
    if (!a || !e.currentTarget.contains(a) || a.getAttribute('target')) return;
    const href = a.getAttribute('href')!;
    if (!href.startsWith('/')) return;
    e.preventDefault();
    router.history.push(href);
  };
}
