import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { X } from 'lucide-react';
import { companionWindow, type CompanionLook, type CompanionWindow } from '@/platform';
import { Avatar } from '@/ui';
import { companionMessages } from './messages';

const DRAG_THRESHOLD = 4;
const STEP = 16;
const BIG_STEP = 64;
const AVATAR_PX = 64;
const AVATAR_SHARE = 0.72;
const KEY_STEPS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const EMPTY: CompanionLook = { name: '', avatar: null, attention: false };
const GUIDE_AVATAR = '🧭';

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
    <div className="group relative grid size-full place-items-center select-none">
      <button
        type="button"
        aria-label={look.attention ? `${t('open', { name })}. ${t('news', { name })}` : t('open', { name })}
        aria-describedby="companion-hint"
        title={look.attention ? t('news', { name }) : t('open', { name })}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onClick={onClick}
        onKeyDown={onKeyDown}
        className="relative cursor-grab rounded-[32%] outline-none focus-visible:ring-2 focus-visible:ring-accent active:cursor-grabbing"
        style={{ transform: `scale(${scale.toFixed(3)})` }}
      >
        <span aria-hidden className="pointer-events-none block drop-shadow-md">
          <Avatar kind="agent" name={name} src={look.avatar ?? GUIDE_AVATAR} size="xl" mood="idle" />
        </span>
        {look.attention && <span aria-hidden data-testid="companion-dot" className="absolute -top-0.5 -right-0.5 size-3.5 rounded-full bg-accent ring-2 ring-surface" />}
      </button>
      <span id="companion-hint" className="sr-only">
        {t('moveHint')}
      </span>
      <button
        type="button"
        aria-label={t('hide')}
        title={t('hide')}
        onClick={() => void win.hide()}
        className="absolute top-0 left-0 grid size-6 place-items-center rounded-full bg-surface text-muted opacity-0 shadow-sm ring-1 ring-border transition-opacity group-hover:opacity-100 hover:text-fg focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-accent motion-reduce:transition-none"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}
