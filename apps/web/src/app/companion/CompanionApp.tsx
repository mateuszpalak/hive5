import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { companionWindow, type CompanionLook, type CompanionWindow } from '@/platform';
import { PlushMascot, resolveAgentAvatar } from '@/ui';
import { companionMessages } from './messages';

const DRAG_THRESHOLD = 4;
const STEP = 16;
const BIG_STEP = 64;
const AVATAR_PX = 64;
const AVATAR_SHARE = 0.72;
const KEY_STEPS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const GUIDE_SLUG = 'hive5-guide';
const GUIDE_MASCOT = '/mascots/hive5-guide.webp';
const EMPTY: CompanionLook = { name: '', avatar: null, attention: false };

function useLook(win: CompanionWindow): CompanionLook {
  const [look, setLook] = useState<CompanionLook>(EMPTY);
  useEffect(() => {
    let stop: (() => void) | null = null;
    let gone = false;
    win
      .look()
      .then((l) => !gone && setLook(l))
      .catch(() => {});
    void win.onLook(setLook).then((un) => (gone ? un() : (stop = un)));
    return () => {
      gone = true;
      stop?.();
    };
  }, [win]);
  return look;
}

function useScale(): number {
  const [side, setSide] = useState(() => Math.min(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const onResize = () => setSide(Math.min(window.innerWidth, window.innerHeight));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return (side * AVATAR_SHARE) / AVATAR_PX;
}

export function CompanionApp({ win = companionWindow }: { win?: CompanionWindow }) {
  const { t } = companionMessages.useT();
  const look = useLook(win);
  const scale = useScale();
  const press = useRef<{ x: number; y: number } | null>(null);
  const dragged = useRef(false);
  const name = look.name || t('defaultName');
  const [broken, setBroken] = useState<string | null>(null);
  const resolved = resolveAgentAvatar(look.avatar, GUIDE_SLUG).image;
  const image = resolved && resolved !== broken ? resolved : GUIDE_MASCOT;

  const onPointerDown = (e: PointerEvent) => {
    if (e.button !== 0) return;
    press.current = { x: e.screenX, y: e.screenY };
    dragged.current = false;
  };
  const onPointerMove = (e: PointerEvent) => {
    const p = press.current;
    if (!p || Math.hypot(e.screenX - p.x, e.screenY - p.y) < DRAG_THRESHOLD) return;
    press.current = null;
    dragged.current = true;
    void win.startDragging();
  };
  const onClick = () => {
    press.current = null;
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    void win.openGuide();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const dir = KEY_STEPS[e.key];
    if (!dir) return;
    e.preventDefault();
    const step = (e.shiftKey ? BIG_STEP : STEP) * window.devicePixelRatio;
    void win.moveBy(dir[0] * step, dir[1] * step);
  };

  return (
    <div className="relative grid size-full place-items-center select-none">
      <button
        type="button"
        aria-label={look.attention ? `${t('open', { name })}. ${t('news', { name })}` : t('open', { name })}
        aria-describedby="companion-hint"
        title={look.attention ? t('news', { name }) : t('open', { name })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onClick={onClick}
        onKeyDown={onKeyDown}
        className="relative cursor-grab rounded-[32%] outline-none focus-visible:ring-2 focus-visible:ring-honey active:cursor-grabbing"
        style={{ transform: `scale(${scale.toFixed(3)})` }}
      >
        <span aria-hidden data-mood="idle" className="pointer-events-none relative block size-16 drop-shadow-[0_6px_10px_rgb(0_0_0/0.45)]" data-testid="companion-bee">
          <PlushMascot image={image} live onBroken={setBroken} className="inset-0" />
        </span>
        {look.attention && <span aria-hidden data-testid="companion-dot" className="absolute top-[12%] right-[12%] size-2.5 rounded-full bg-honey ring-[1.5px] ring-bg" />}
      </button>
      <span id="companion-hint" className="sr-only">
        {t('moveHint')}
      </span>
    </div>
  );
}
