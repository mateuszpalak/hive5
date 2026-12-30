import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { afterNextPaint, announceAppReady, announceConnecting, PAINT_WAIT_CAP_MS } from './boot';

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const INDEX_HTML = read('../../index.html');
const SPLASH_JS = read('../../public/splash/splash.js');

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
  localStorage.clear();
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
    document.documentElement.removeAttribute('data-splash');
    runHead();
    expect(document.documentElement.hasAttribute('data-splash')).toBe(false);
  });

  it('sends the swarm on the first start and after an update, and the calm mark on every other start (D221)', () => {
    win.__TAURI_INTERNALS__ = { invoke: vi.fn() };
    const launch = (version: string) => {
      sessionStorage.clear();
      new Function(headScript.replaceAll('__APP_VERSION__', version))();
      return document.documentElement.getAttribute('data-splash');
    };
    expect(['0.1.2', '0.1.2', '0.1.3', '0.1.3'].map(launch)).toEqual(['swarm', '', 'swarm', '']);
  });

  it('shows no splash in a plain browser', () => {
    runHead();
    expect(document.documentElement.hasAttribute('data-splash')).toBe(false);
  });
});

describe('splash.js', () => {
  const splashMarkup = /<div id="hive-splash"[^>]*><\/div>/.exec(INDEX_HTML)?.[0] ?? '';
  const splash = () => document.getElementById('hive-splash');

  function boot(kind: '' | 'swarm' | null) {
    const calls: { cmd: string; args: unknown; splashOnScreen: boolean }[] = [];
    win.__TAURI_INTERNALS__ = {
      invoke: vi.fn((cmd: string, args: unknown) => {
        calls.push({ cmd, args, splashOnScreen: !!splash() && document.documentElement.hasAttribute('data-splash') });
        return Promise.resolve(null);
      }),
    };
    localStorage.setItem('hive.splash.sound', 'off');
    Element.prototype.animate = vi.fn() as never;
    if (kind !== null) document.documentElement.setAttribute('data-splash', kind);
    document.body.innerHTML = `${splashMarkup}<div id="root"></div>`;
    new Function(SPLASH_JS)();
    return calls;
  }

  async function runFrames(ms: number) {
    for (let t = 0; t < ms; t += 50) {
      nextFrame();
      await vi.advanceTimersByTimeAsync(50);
    }
  }

  afterEach(() => {
    delete (Element.prototype as Partial<Element>).animate;
  });

  it('reveals the window only after a frame with the splash was painted', async () => {
    const calls = boot('');
    expect(splash()!.querySelectorAll('.side')).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(0);
    nextFrame();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toHaveLength(0);
    nextFrame();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toEqual([{ cmd: 'app_window_reveal', args: { source: 'splash' }, splashOnScreen: true }]);
  });

  it('shows bees only in the swarm', () => {
    boot('');
    expect(splash()!.querySelectorAll('.bee')).toHaveLength(0);
    boot('swarm');
    expect(splash()!.querySelectorAll('.bee').length).toBeGreaterThan(60);
  });

  it('puts the mark together in the swarm too, once the bees have left the middle (PLQ-969)', async () => {
    const delays = async (kind: '' | 'swarm') => {
      boot(kind);
      await runFrames(1000);
      const animate = vi.mocked(Element.prototype.animate);
      return animate.mock.calls.filter((_, i) => (animate.mock.contexts[i] as Element).matches('.side, .word')).map(([, options]) => (options as KeyframeAnimationOptions).delay);
    };
    const calm = await delays('');
    expect(calm).toHaveLength(6);
    expect(await delays('swarm')).toEqual(calm.map((delay) => Number(delay) + 680));
  });

  it('leaves within a second and a half once the app is ready', async () => {
    boot('');
    document.dispatchEvent(new Event('hive:app-ready'));
    await runFrames(300);
    expect(splash()).not.toBeNull();
    await runFrames(1200);
    expect(splash()).toBeNull();
    expect(document.documentElement.hasAttribute('data-splash')).toBe(false);
  });

  it('stays while the app connects, says so after a moment, and leaves when it is connected', async () => {
    boot('');
    const connected = announceConnecting('Connecting to Hive5…');
    document.dispatchEvent(new Event('hive:app-ready'));
    await runFrames(500);
    const status = splash()!.querySelector('.status')!;
    expect(status.textContent).toBe('Connecting to Hive5…');
    expect(status.classList.contains('in')).toBe(false);
    await runFrames(1500);
    expect(status.classList.contains('in')).toBe(true);
    connected();
    await runFrames(600);
    expect(splash()).toBeNull();
  });

  it('gives up waiting for the connection, so the app can say what is wrong', async () => {
    boot('');
    announceConnecting('Connecting to Hive5…');
    await runFrames(9500);
    expect(splash()).toBeNull();
  });

  it('without a splash: removes its markup and leaves the reveal to the app', async () => {
    const calls = boot(null);
    expect(splash()).toBeNull();
    await runFrames(2000);
    expect(calls).toHaveLength(0);
  });
});
