import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';

export interface ComposerFieldProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value' | 'onChange' | 'onSubmit' | 'rows'> {
  value: string;
  onChange(value: string): void;
  /** Enter (without Shift) or the send button; only called while there is something to send */
  onSubmit(): void;
  /** the send button's accessible name and tooltip */
  sendLabel: string;
  sendTitle?: string;
  sending?: boolean;
  /** extra condition for sending (the trimmed text must be non-empty in any case) */
  canSend?: boolean;
  /** controls before the text (left of the field, e.g. an attach menu) */
  start?: ReactNode;
  /** the outer field's classes */
  fieldClassName?: string;
}

/**
 * D70: one rounded field (radius 20, a faint stroke, a step lighter than the plane) with an
 * auto-growing textarea and a round send button inside it, honey once there is something to send.
 * Enter sends, Shift+Enter adds a new line. The chat composer (`modules/chat/components/Composer.tsx`)
 * has the same look; this is the plain field for other screens.
 */
export const ComposerField = forwardRef<HTMLTextAreaElement, ComposerFieldProps>(function ComposerField(
  { value, onChange, onSubmit, sendLabel, sendTitle, sending = false, canSend: allowed = true, start, fieldClassName, className, disabled, onKeyDown, ...rest },
  ref,
) {
  const inner = useRef<HTMLTextAreaElement>(null);
  useImperativeHandle(ref, () => inner.current!, []);
  const canSend = allowed && !disabled && value.trim().length > 0;

  // grows with the text up to its CSS max-height, then scrolls
  useLayoutEffect(() => {
    const el = inner.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).maxHeight) || 240;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [value]);

  const submit = () => {
    if (canSend && !sending) onSubmit();
  };
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <div
      className={cn(
        'min-h-control-field rounded-4xl border border-border bg-surface p-[7px] transition-[border-color,box-shadow] duration-150 focus-within:border-border-strong focus-within:ring-[3px] focus-within:ring-ring/15',
        disabled ? 'opacity-60' : 'hover:border-border-strong',
        fieldClassName,
      )}
    >
      <div className="flex items-end gap-1">
        {start}
        <textarea
          ref={inner}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={keyDown}
          className={cn(
            'max-h-[min(15rem,38dvh)] min-h-control-sm min-w-0 flex-1 resize-none bg-transparent px-1.5 py-1 text-[15px] leading-6 text-fg caret-ring outline-none placeholder:truncate placeholder:text-subtle disabled:cursor-not-allowed pointer-coarse:min-h-control-md pointer-coarse:py-2 pointer-coarse:text-base',
            className,
          )}
          {...rest}
        />
        <Button
          variant={canSend ? 'primary' : 'ghost'}
          size="icon"
          aria-label={sendLabel}
          title={sendTitle ?? sendLabel}
          loading={sending}
          disabled={!canSend}
          onClick={submit}
          icon={<ArrowUp className="size-4" strokeWidth={2.25} aria-hidden />}
          className={cn('shrink-0 rounded-full', !canSend && 'bg-hover text-subtle disabled:opacity-100')}
        />
      </div>
    </div>
  );
});
