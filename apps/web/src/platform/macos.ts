import { getTheme, THEME_EVENT } from '@/lib/theme';

const TOP_EDGE_PX = 2;
const DRAG_ATTR = 'data-tauri-drag-region';
const INTERACTIVE =
  'a,button,input,select,textarea,label,summary,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="menuitem"],[role="tab"],[tabindex]:not([tabindex="-1"])';

export function isMacUserAgent(nav: Pick<Navigator, 'platform' | 'userAgent'> = navigator): boolean {
  return /mac/i.test(nav.platform || nav.userAgent || '') && !/iphone|ipad|ipod/i.test(nav.userAgent || '');
}

export function windowTopDragTarget(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element) || target.closest(INTERACTIVE) || target.closest('[role="dialog"]')) return null;
  const header = target.closest<HTMLElement>('header, [data-page-header]');
  if (!header || header.getBoundingClientRect().top > TOP_EDGE_PX) return null;
  return header;
}

export function titleBarPressTarget(target: EventTarget | null, clientY: number, titleBarHeight: number): boolean {
  if (clientY < 0 || clientY >= titleBarHeight) return false;
  if (!(target instanceof Element) || target.closest(INTERACTIVE) || target.closest('[role="dialog"]')) return false;
  return !target.closest(`[${DRAG_ATTR}]`);
}

function titleBarHeight(root: HTMLElement): number {
  const value = Number.parseFloat(getComputedStyle(root).getPropertyValue('--titlebar-height'));
  return Number.isFinite(value) ? value : 0;
}

let installed = false;

export function installMacWindowChrome(): void {
  if (installed) return;
  installed = true;
  const root = document.documentElement;
  root.dataset['platform'] = 'macos';

  const currentWindow = import('@tauri-apps/api/window').then(({ getCurrentWindow }) => getCurrentWindow());

  window.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0) return;
      const header = windowTopDragTarget(e.target);
      if (header) {
        if (!header.hasAttribute(DRAG_ATTR)) header.setAttribute(DRAG_ATTR, 'deep');
        return;
      }
      if (e.detail > 1 || root.hasAttribute('data-fullscreen')) return;
      if (titleBarPressTarget(e.target, e.clientY, titleBarHeight(root))) void currentWindow.then((win) => win.startDragging()).catch(() => {});
    },
    true,
  );

  void currentWindow.then(async (win) => {
    const syncTheme = () => {
      const pref = getTheme();
      void win.setTheme(pref === 'system' ? null : pref).catch(() => {});
    };
    syncTheme();
    window.addEventListener(THEME_EVENT, syncTheme);

    const syncFullscreen = async () => {
      const fullscreen = await win.isFullscreen().catch(() => false);
      root.toggleAttribute('data-fullscreen', fullscreen);
    };
    await syncFullscreen();
    await win.onResized(() => void syncFullscreen());
  });
}
