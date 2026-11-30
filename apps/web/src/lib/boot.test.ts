import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterNextPaint, announceAppReady, PAINT_WAIT_CAP_MS } from './boot';

// Startup order (PLQ-469): window hidden → splash painted → window revealed → app ready → splash out.

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const INDEX_HTML = read('../../index.html');
const SPLASH_JS = read('../../public/splash/splash.js');

/** animation frames run only when the test says a frame happens */
let frames: FrameRequestCallback[] = [];
function nextFrame() {
  const due = frames;
  frames = [];
  for (const cb of due) cb(performance.now());
}

type Tauri = { invoke: ReturnType<typeof vi.fn> };
const win = window as unknown as { __TAURI_INTERNALS__?: Tauri };

beforeEach(() => {
  frames = [];
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-splash');
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete win.__TAURI_INTERNALS__;
});

describe('afterNextPaint', () => {
  it('waits for a painted frame (two animation frames)', () => {
    const fn = vi.fn();
    afterNextPaint(fn);
    nextFrame();
    expect(fn).not.toHaveBeenCalled();
    nextFrame();
    expect(fn).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PAINT_WAIT_CAP_MS);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('gives up waiting after the cap (a hidden window may never run frames)', () => {
    const fn = vi.fn();
    afterNextPaint(fn);
    vi.advanceTimersByTime(PAINT_WAIT_CAP_MS);
    expect(fn).toHaveBeenCalledTimes(1);
    nextFrame();
    nextFrame();
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

describe('announceAppReady', () => {
  it('without a splash: announces and reveals the window after the app painted', () => {
    const reveal = vi.fn();
    const ready = vi.fn();
    document.addEventListener('hive:app-ready', ready, { once: true });
    announceAppReady(reveal);
    expect(reveal).not.toHaveBeenCalled();
    nextFrame();
    nextFrame();
    expect(ready).toHaveBeenCalledTimes(1);
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  it('with the splash on screen: announces only, the splash owns the reveal', () => {
    document.documentElement.setAttribute('data-splash', '');
    const reveal = vi.fn();
    const ready = vi.fn();
    document.addEventListener('hive:app-ready', ready, { once: true });
    announceAppReady(reveal);
    nextFrame();
    nextFrame();
    expect(ready).toHaveBeenCalledTimes(1);
    expect(reveal).not.toHaveBeenCalled();
  });
});

describe('index.html boot order', () => {
  const headScript = /<head>[\s\S]*?<script>([\s\S]*?)<\/script>[\s\S]*?<\/head>/.exec(INDEX_HTML)?.[1] ?? '';
  const runHead = () => new Function(headScript)();

  it('puts the splash markup and script before the app root and the app bundle', () => {
    const order = ['/splash/splash.css', 'id="hive-splash"', '<script src="/splash/splash.js">', '<div id="root">', 'src="/src/main.tsx"'].map((s) => INDEX_HTML.indexOf(s));
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it('decides the splash before the first paint: in the desktop app, once per launch', () => {
    expect(headScript).toContain('data-splash');
    win.__TAURI_INTERNALS__ = { invoke: vi.fn() };
    runHead();
    expect(document.documentElement.hasAttribute('data-splash')).toBe(true);
    // a reload in the same launch ("Change server", first run done): no splash, the app reveals
    document.documentElement.removeAttribute('data-splash');
    runHead();
    expect(document.documentElement.hasAttribute('data-splash')).toBe(false);
  });

  it('shows no splash in a plain browser', () => {
    runHead();
    expect(document.documentElement.hasAttribute('data-splash')).toBe(false);
  });
});

describe('splash.js window reveal', () => {
  const splashMarkup = /<div\s+id="hive-splash"[\s\S]*?<\/div>\s*<\/div>/.exec(INDEX_HTML)?.[0] ?? '';

  function boot(withSplash: boolean) {
    const calls: { cmd: string; args: unknown; splashOnScreen: boolean }[] = [];
    win.__TAURI_INTERNALS__ = {
      invoke: vi.fn((cmd: string, args: unknown) => {
        calls.push({ cmd, args, splashOnScreen: !!document.getElementById('hive-splash') && document.documentElement.hasAttribute('data-splash') });
        return Promise.resolve(null);
      }),
    };
    // the meadow never finishes decoding here: the splash waits its 500 ms cap
    vi.stubGlobal(
      'Image',
      class {
        onload: unknown = null;
        onerror: unknown = null;
        src = '';
        decode = () => new Promise(() => {});
      },
    );
    if (withSplash) document.documentElement.setAttribute('data-splash', '');
    document.body.innerHTML = `${splashMarkup}<div id="root"></div>`;
    new Function(SPLASH_JS)();
    return calls;
  }

  it('reveals the window only after a frame with the splash was painted', async () => {
    const calls = boot(true);
    expect(document.querySelector('#hive-splash .hive')).not.toBeNull();
    // the meadow is still decoding: nothing is revealed before its cap
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toHaveLength(0);
    nextFrame();
    expect(calls).toHaveLength(0);
    nextFrame();
    expect(calls).toEqual([{ cmd: 'app_window_reveal', args: { source: 'splash' }, splashOnScreen: true }]);
  });

  it('starts the animation only once the window is revealed', async () => {
    const calls = boot(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(frames).toHaveLength(1); // only the paint wait, no animation frame yet
    nextFrame();
    nextFrame();
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(0);
    expect(frames).toHaveLength(1); // now the first animation frame is queued
  });

  it('without a splash: removes its markup and leaves the reveal to the app', async () => {
    const calls = boot(false);
    expect(document.getElementById('hive-splash')).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    nextFrame();
    nextFrame();
    expect(calls).toHaveLength(0);
  });
});
