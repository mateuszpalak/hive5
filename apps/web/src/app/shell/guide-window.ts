import { useEffect } from 'react';
import { guideChatWindow } from '@/platform';

const OPEN_LAYER = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]';

export function closesGuideWindow(event: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing'>, root: ParentNode = document): boolean {
  return event.key === 'Escape' && !event.defaultPrevented && !event.isComposing && root.querySelector(OPEN_LAYER) === null;
}

export function useGuideWindowChrome(close: () => Promise<void> = guideChatWindow.close): void {
  useEffect(() => {
    const { documentElement: html, body } = document;
    html.style.background = 'transparent';
    body.style.background = 'transparent';
    const onKey = (event: KeyboardEvent) => {
      if (closesGuideWindow(event)) void close().catch(() => {});
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      html.style.background = '';
      body.style.background = '';
    };
  }, [close]);
}
