/**
 * macOS desktop window chrome (Tauri only; see `src-tauri/tauri.macos.conf.json`).
 *
 * The window there has an overlay title bar (traffic lights float over the sidebar) and a
 * transparent background with the native `sidebar` vibrancy material behind the webview. This
 * module wires the web side of that:
 *  - `<html data-platform="macos">` — the CSS hook for the title-bar inset and the translucent
 *    sidebar (styles.css); `data-fullscreen` while full screen (no traffic lights → no inset);
 *  - dragging the window by any header touching the top edge of the window (there is no native
 *    title bar left to grab);
 *  - the native window appearance follows the app theme, so the vibrancy matches light/dark.
 *
 * Nothing here runs in a browser or on Windows/Linux.
 */
import { getTheme, THEME_EVENT } from '@/lib/theme';

/** a header counts as the window's title bar when it starts this close to the top edge */
const TOP_EDGE_PX = 2;
const DRAG_ATTR = 'data-tauri-drag-region';
const INTERACTIVE =
  'a,button,input,select,textarea,label,summary,[contenteditable]:not([contenteditable="false"]),[role="button"],[role="link"],[role="menuitem"],[role="tab"],[tabindex]:not([tabindex="-1"])';

export function isMacUserAgent(nav: Pick<Navigator, 'platform' | 'userAgent'> = navigator): boolean {
  return /mac/i.test(nav.platform || nav.userAgent || '') && !/iphone|ipad|ipod/i.test(nav.userAgent || '');
}

/**
 * The page header under the pointer when it sits at the top edge of the window (where the title
 * bar used to be), unless the press started on something interactive. Marked with
 * `data-tauri-drag-region="deep"`, Tauri's drag script then moves the window — buttons, links and
 * inputs inside the header keep working.
 */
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

  // runs (capture phase) before Tauri's own drag handler, which listens on `document`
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
      // 'system' → null: let the window follow macOS again (a forced theme would also pin
      // `prefers-color-scheme` inside the webview)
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
