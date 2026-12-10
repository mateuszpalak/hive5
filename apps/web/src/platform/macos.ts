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

let installed = false;

export function installMacWindowChrome(): void {
  if (installed) return;
  installed = true;
  const root = document.documentElement;
  root.dataset['platform'] = 'macos';

  window.addEventListener(
    'mousedown',
    (e) => {
      if (e.button !== 0) return;
      const header = windowTopDragTarget(e.target);
      if (header && !header.hasAttribute(DRAG_ATTR)) header.setAttribute(DRAG_ATTR, 'deep');
    },
    true,
  );

  void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
    const win = getCurrentWindow();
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
