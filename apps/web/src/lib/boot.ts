/**
 * The app's side of the startup order (PLQ-469). The desktop window is shown only once a frame has
 * been painted (apps/desktop/src-tauri/src/startup.rs):
 *
 * 1. index.html decides before the first paint whether the startup splash runs (`<html data-splash>`);
 * 2. public/splash/splash.js paints the splash and reveals the window after that frame;
 * 3. the app renders behind the splash and, once it has painted, announces `hive:app-ready`; the
 *    splash fades out when both its animation and the app are done.
 *
 * Without a splash (browser, or a reload after "Change server") the app reveals the window itself
 * after its own first frame.
 */

/** Longest wait for a painted frame: a hidden window (Windows / Linux) may never run animation frames. */
export const PAINT_WAIT_CAP_MS = 300;

/** Runs `fn` once a frame has been painted (two animation frames), or after `capMs` at the latest. */
export function afterNextPaint(fn: () => void, capMs = PAINT_WAIT_CAP_MS): void {
  let done = false;
  const run = () => {
    if (done) return;
    done = true;
    fn();
  };
  requestAnimationFrame(() => requestAnimationFrame(run));
  setTimeout(run, capMs);
}

/** Is the startup splash on screen (it owns the window reveal then)? */
export function splashActive(doc: Document = document): boolean {
  return doc.documentElement.hasAttribute('data-splash');
}

/** Call after the first render: tells the splash the app is ready and reveals the window when no splash does. */
export function announceAppReady(reveal: () => void, doc: Document = document): void {
  afterNextPaint(() => {
    performance.mark?.('hive:app-ready');
    doc.dispatchEvent(new Event('hive:app-ready'));
    if (!splashActive(doc)) reveal();
  });
}
