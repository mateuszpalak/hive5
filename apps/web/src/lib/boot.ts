export const PAINT_WAIT_CAP_MS = 300;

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

export function splashActive(doc: Document = document): boolean {
  return doc.documentElement.hasAttribute('data-splash');
}

export function announceAppReady(reveal: () => void, doc: Document = document): void {
  afterNextPaint(() => {
    performance.mark?.('hive:app-ready');
    doc.dispatchEvent(new Event('hive:app-ready'));
    if (!splashActive(doc)) reveal();
  });
}

export function announceConnecting(label: string, doc: Document = document): () => void {
  doc.dispatchEvent(new CustomEvent('hive:app-connecting', { detail: label }));
  return () => {
    doc.dispatchEvent(new Event('hive:app-connected'));
  };
}
