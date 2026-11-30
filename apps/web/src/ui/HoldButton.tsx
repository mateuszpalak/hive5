import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import { Button, type ButtonSize, type ButtonVariant } from './Button';
import { cn } from './cn';
import { uiMessages } from './messages';

/** ms to hold before a high-risk action fires */
export const HOLD_MS = 1200;

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export interface HoldButtonProps {
  onConfirm: () => void;
  children: ReactNode;
  /** idle hint for assistive tech and the tooltip, e.g. "Hold to approve" */
  hint?: string;
  /** label of the second step under reduced motion (no hold animation) */
  confirmLabel?: string;
  durationMs?: number;
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  disabled?: boolean;
  className?: string;
}

/**
 * Press-and-hold confirmation for a high-risk action. The pointer, Space or Enter must stay down
 * for `durationMs`; a ring fills meanwhile and letting go early cancels. Under
 * prefers-reduced-motion there is no animation: the first activation arms a confirm step and the
 * second one confirms (also the path for switch / screen-reader users who cannot hold).
 */
export function HoldButton({
  onConfirm,
  children,
  hint: hintProp,
  confirmLabel: confirmLabelProp,
  durationMs = HOLD_MS,
  variant = 'primary',
  size = 'sm',
  loading,
  disabled,
  className,
}: HoldButtonProps) {
  const hint = hintProp ?? uiMessages.t('hold.hint');
  const confirmLabel = confirmLabelProp ?? uiMessages.t('confirm');
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const [armed, setArmed] = useState(false);
  const [nudge, setNudge] = useState(false);
  const frame = useRef<number | null>(null);
  const started = useRef(0);
  const fired = useRef(false);
  const reduced = prefersReducedMotion();

  const stop = useCallback(() => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
    frame.current = null;
  }, []);
  useEffect(() => stop, [stop]);

  // the armed confirm step (reduced motion) falls back after a few seconds
  useEffect(() => {
    if (!armed) return;
    const t = setTimeout(() => setArmed(false), 5000);
    return () => clearTimeout(t);
  }, [armed]);
  useEffect(() => {
    if (!nudge) return;
    const t = setTimeout(() => setNudge(false), 2500);
    return () => clearTimeout(t);
  }, [nudge]);

  const begin = () => {
    if (disabled || loading || reduced || frame.current !== null) return;
    fired.current = false;
    started.current = performance.now();
    setHolding(true);
    setNudge(false);
    const tick = (now: number) => {
      const p = Math.min(1, (now - started.current) / durationMs);
      setProgress(p);
      if (p >= 1) {
        frame.current = null;
        fired.current = true;
        setHolding(false);
        setProgress(0);
        onConfirm();
        return;
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  };

  const end = () => {
    if (reduced) return;
    const wasHolding = frame.current !== null;
    stop();
    setHolding(false);
    setProgress(0);
    // a short press: tell the person what this button wants
    if (wasHolding && !fired.current) setNudge(true);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    begin();
  };
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    if (!e.repeat) begin();
  };
  const onKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (e.key !== ' ' && e.key !== 'Enter') return;
    e.preventDefault();
    end();
  };

  if (reduced) {
    return (
      <Button
        variant={armed ? 'danger' : variant}
        size={size}
        loading={loading}
        disabled={disabled}
        className={className}
        aria-description={armed ? undefined : uiMessages.t('hold.secondClick')}
        onClick={() => {
          if (!armed) return setArmed(true);
          setArmed(false);
          onConfirm();
        }}
      >
        {armed ? confirmLabel : children}
      </Button>
    );
  }

  const r = 7;
  const c = 2 * Math.PI * r;
  return (
    <span className="relative inline-flex">
      <Button
        variant={variant}
        size={size}
        loading={loading}
        disabled={disabled}
        title={hint}
        aria-description={hint}
        data-holding={holding || undefined}
        className={cn('touch-none [-webkit-touch-callout:none]', holding && 'scale-[0.98]', className)}
        icon={
          <svg viewBox="0 0 18 18" className="size-4 -rotate-90" aria-hidden>
            <circle cx="9" cy="9" r={r} fill="none" stroke="currentColor" strokeOpacity={0.28} strokeWidth="2.25" />
            <circle
              cx="9"
              cy="9"
              r={r}
              fill="none"
              stroke="currentColor"
              strokeWidth="2.25"
              strokeLinecap="round"
              strokeDasharray={c}
              strokeDashoffset={c * (1 - progress)}
              className={cn(!holding && 'transition-[stroke-dashoffset] duration-200 ease-out')}
            />
          </svg>
        }
        onPointerDown={onPointerDown}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
        onBlur={end}
        onContextMenu={(e) => e.preventDefault()}
      >
        {children}
      </Button>
      <span role="status" className={cn('pointer-events-none absolute top-full left-0 mt-1 text-xs whitespace-nowrap text-muted', !nudge && 'sr-only')}>
        {nudge ? hint : ''}
      </span>
    </span>
  );
}
