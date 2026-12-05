import type { MouseEvent } from 'react';
import { useRouter } from '@tanstack/react-router';

/**
 * Client-side navigation for the plain `href` rows of a `ListGroup` (`ListRow href`): a plain
 * left click on a link inside the list goes through the router (no page reload); ⌘ / Ctrl / Shift
 * and middle clicks keep the browser's behaviour (a new tab or window). Feed links carry their own
 * query string (`/chat/…?message=…`), so they stay hrefs instead of typed `to` routes.
 */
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
