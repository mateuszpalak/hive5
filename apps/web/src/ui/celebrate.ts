/**
 * A small, rare moment of joy: a plush bee flies across the screen leaving a trail of pollen.
 * Pure DOM + Web Animations, pointer-events: none (never blocks), skipped under prefers-reduced-motion,
 * and rate-limited per moment so it stays special.
 *
 * It only flies for moments that really finish something — never for a single click:
 * - `gate-opened` — an approval gate actually passed (status → approved), not merely a vote recorded;
 * - `run-succeeded` — a workflow run reached „Zakończony”;
 * - `task-column-cleared` — the last open task of a board column / project went to done
 *   (for the tasks board; the caller decides when a column is really cleared).
 * A call without `kind` does nothing unless `force` is set (previews, tests).
 */

const BEE = '/splash/bee.webp';
const WINGS = '/splash/wings.svg';
const BEE_RATIO = 540 / 480; // bee.webp height / width
const FLIGHT_MS = 2600;

export type CelebrationKind = 'gate-opened' | 'run-succeeded' | 'task-column-cleared';

/** Per-moment cooldowns: one kind never silences another, but none repeats within its window. */
export const CELEBRATION_COOLDOWN_MS: Readonly<Record<CelebrationKind, number>> = {
  'gate-opened': 30_000,
  'run-succeeded': 30_000,
  'task-column-cleared': 120_000,
};

const lastAt = new Map<CelebrationKind | 'forced', number>();

export interface CelebrateOptions {
  /** which moment is being celebrated (required for the bee to fly, unless `force`) */
  kind?: CelebrationKind;
  /** ignore the cooldown (tests, previews) */
  force?: boolean;
}

/** test helper: forget every cooldown */
export function resetCelebrations(): void {
  lastAt.clear();
}

function reducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Returns true when the bee actually took off. */
export function celebrate(opts: CelebrateOptions = {}): boolean {
  if (typeof document === 'undefined' || !document.body) return false;
  if (reducedMotion() || document.visibilityState === 'hidden') return false;
  if (!opts.kind && !opts.force) return false;
  const now = performance.now();
  if (!opts.force && opts.kind && now - (lastAt.get(opts.kind) ?? -Infinity) < CELEBRATION_COOLDOWN_MS[opts.kind]) return false;
  // two moments landing together (a gate opens and the run finishes) fly one bee, not two
  if (!opts.force && document.querySelector('[data-celebrate]')) return false;
  const probe = document.createElement('div');
  if (typeof probe.animate !== 'function') return false;
  lastAt.set(opts.kind ?? 'forced', now);

  const W = window.innerWidth;
  const H = window.innerHeight;
  const size = Math.round(Math.min(132, Math.max(84, W * 0.075)));

  const layer = document.createElement('div');
  layer.setAttribute('aria-hidden', 'true');
  layer.dataset['celebrate'] = '';
  Object.assign(layer.style, { position: 'fixed', inset: '0', zIndex: '2147482000', pointerEvents: 'none', overflow: 'hidden' } satisfies Partial<CSSStyleDeclaration>);

  // flight path: a lazy arc from bottom-left to top-right with a gentle wobble
  const y0 = H * (0.62 + Math.random() * 0.12);
  const y1 = H * (0.16 + Math.random() * 0.1);
  const lift = H * 0.14;
  const at = (t: number) => {
    const x = -size * 1.4 + (W + size * 2.8) * t;
    const y = y0 + (y1 - y0) * t - Math.sin(Math.PI * t) * lift + Math.sin(t * Math.PI * 5) * size * 0.12;
    return { x, y };
  };

  const STEPS = 40;
  const frames: Keyframe[] = [];
  for (let i = 0; i <= STEPS; i++) {
    const t = i / STEPS;
    const { x, y } = at(t);
    const ahead = at(Math.min(1, t + 0.02));
    const tilt = Math.max(-18, Math.min(18, (Math.atan2(ahead.y - y, ahead.x - x) * 180) / Math.PI));
    frames.push({ transform: `translate(${x - size / 2}px, ${y - size * BEE_RATIO * 0.6}px) rotate(${tilt}deg)`, offset: t });
  }

  const bee = document.createElement('div');
  Object.assign(bee.style, { position: 'absolute', left: '0', top: '0', width: `${size}px`, height: `${size * BEE_RATIO}px`, willChange: 'transform' } satisfies Partial<CSSStyleDeclaration>);
  const wings = document.createElement('img');
  wings.src = WINGS;
  wings.alt = '';
  Object.assign(wings.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', transformOrigin: '38% 34%' } satisfies Partial<CSSStyleDeclaration>);
  const body = document.createElement('img');
  body.src = BEE;
  body.alt = '';
  Object.assign(body.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', filter: 'drop-shadow(0 8px 12px rgba(80, 40, 0, 0.3))' } satisfies Partial<CSSStyleDeclaration>);
  bee.append(wings, body);
  layer.append(bee);

  // pollen trail: sparks that light up as the bee passes
  const sparks: Animation[] = [];
  for (let i = 1; i < 18; i++) {
    const t = i / 18;
    const { x, y } = at(t);
    const s = document.createElement('span');
    const d = 5 + Math.random() * 6;
    Object.assign(s.style, {
      position: 'absolute',
      left: `${x - size * 0.38 + (Math.random() - 0.5) * 14}px`,
      top: `${y + size * 0.12 + (Math.random() - 0.5) * 14}px`,
      width: `${d}px`,
      height: `${d}px`,
      borderRadius: '50%',
      background: i % 3 ? '#fde68a' : '#f59e0b',
      boxShadow: '0 0 8px rgba(251, 191, 36, 0.8)',
      opacity: '0',
    } satisfies Partial<CSSStyleDeclaration>);
    layer.append(s);
    sparks.push(
      s.animate(
        [
          { opacity: 0, transform: 'scale(0.4)' },
          { opacity: 0.95, transform: 'scale(1)', offset: 0.15 },
          { opacity: 0, transform: 'translateY(18px) scale(0.3)' },
        ],
        { duration: 1500, delay: FLIGHT_MS * t, easing: 'ease-out', fill: 'both' },
      ),
    );
  }

  document.body.append(layer);
  wings.animate([{ transform: 'scaleY(1)' }, { transform: 'scaleY(0.3)' }], { duration: 70, iterations: Infinity, direction: 'alternate' });
  const flight = bee.animate(frames, { duration: FLIGHT_MS, easing: 'cubic-bezier(0.35, 0.05, 0.55, 0.95)', fill: 'both' });

  const done = () => layer.remove();
  const safety = window.setTimeout(done, FLIGHT_MS + 1600);
  void Promise.all([flight.finished, ...sparks.map((a) => a.finished)])
    .catch(() => undefined)
    .then(() => {
      window.clearTimeout(safety);
      done();
    });
  return true;
}
