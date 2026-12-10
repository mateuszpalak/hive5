import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';

/**
 * PLQ-627: the two layouts of the one composer. `bar`: the field takes the whole width, two lines
 * high, over a bar ("+", the controls, Send), like a chat app Build (D82): every conversation and the agent
 * page. `row`: one row ("+", the field, Send): a thread reply, an edited message, other screens.
 */
export type ComposerLayout = 'bar' | 'row';

/** The textarea's classes in a composer frame (shared by the chat composer and `ComposerField`). */
export function composerTextareaClass(layout: ComposerLayout): string {
  return cn(
    'max-h-[min(15rem,38dvh)] min-w-0 resize-none bg-transparent px-1.5 py-1 text-[15px] leading-6 text-fg caret-ring outline-none placeholder:truncate placeholder:text-subtle disabled:cursor-not-allowed pointer-coarse:py-2 pointer-coarse:text-base',
    layout === 'bar' ? 'min-h-12 w-full px-2.5 pt-1.5' : 'min-h-control-sm flex-1 pointer-coarse:min-h-control-md',
  );
}

export interface ComposerFrameProps {
  layout: ComposerLayout;
  /** the textarea */
  field: ReactNode;
  /** inside the frame, above the field (pending files, tokens) */
  above?: ReactNode;
  /** left of the field (`row`) or at the start of the bar (`bar`): the "+" menu */
  start?: ReactNode;
  /** `bar` only: the controls between "+" and Send (they scroll sideways when they do not fit) */
  tools?: ReactNode;
  /** the send control (the round send button, "Stop · Esc", press-and-hold …) */
  send: ReactNode;
  disabled?: boolean;
  /** files are dragged over it */
  highlight?: boolean;
  className?: string;
}

/**
 * D70, PLQ-627: the one composer frame: a rounded field (radius 20, a faint stroke, a step lighter
 * than the plane) holding the text and the controls. The chat composer, the agent page's start field
 * and `ComposerField` all draw it, so they look the same.
 */
export function ComposerFrame({ layout, field, above, start, tools, send, disabled, highlight, className }: ComposerFrameProps) {
  return (
    <div
      className={cn(
        // the 7 px inset around the button row makes the big input box (control-field: 44 px, 48 on touch)
        'min-h-control-field rounded-4xl border border-border bg-surface p-[7px] transition-[border-color,box-shadow] duration-150 focus-within:border-border-strong focus-within:ring-[3px] focus-within:ring-ring/15',
        disabled ? 'opacity-60' : 'hover:border-border-strong',
        highlight && 'border-accent bg-accent-soft/40 ring-2 ring-ring/25',
        className,
      )}
    >
      {above}
      {layout === 'bar' ? (
        <div className="flex flex-col gap-1">
          {field}
          <div className="flex items-center gap-1" data-testid="composer-bar">
            {start}
            {/* the padding keeps the focus rings of the chips visible inside the scroller */}
            <div className="-m-0.5 flex min-w-0 flex-1 items-center gap-1 overflow-x-auto p-0.5 [scrollbar-width:none]" data-testid="composer-tools">
              {tools}
            </div>
            {send}
          </div>
        </div>
      ) : (
        <div className="flex items-end gap-1">
          {start}
          {field}
          {send}
        </div>
      )}
    </div>
  );
}

/** D70: the round send button: honey once there is something to send, muted until then. */
export function ComposerSendButton({
  canSend,
  sending = false,
  label,
  title,
  onClick,
  icon,
  type = 'button',
  testId,
}: {
  canSend: boolean;
  sending?: boolean;
  label: string;
  title?: string | undefined;
  onClick?: () => void;
  icon?: ReactNode;
  type?: 'button' | 'submit';
  testId?: string | undefined;
}) {
  return (
    <Button
      type={type}
      variant={canSend ? 'primary' : 'ghost'}
      size="icon"
      aria-label={label}
      title={title ?? label}
      loading={sending}
      disabled={!canSend}
      onClick={onClick}
      data-testid={testId}
      icon={icon ?? <ArrowUp className="size-4" strokeWidth={2.25} aria-hidden />}
      className={cn('shrink-0 rounded-full', !canSend && 'bg-hover text-subtle disabled:opacity-100')}
    />
  );
}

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
  /** `row` (default) or `bar` (the field over a bar of controls) */
  layout?: ComposerLayout;
  /** `bar`: the controls between `start` and Send */
  tools?: ReactNode;
  /** replaces the round send button (e.g. press-and-hold for Full) */
  send?: ReactNode;
  /** `mod-enter`: Ctrl/⌘+Enter sends and Enter adds a new line (starting a run); default Enter */
  submitKey?: 'enter' | 'mod-enter';
  /** the send button's test id */
  sendTestId?: string;
}

/**
 * D70: the composer frame with an auto-growing textarea and the round send button. Enter sends,
 * Shift+Enter adds a new line (or Ctrl/⌘+Enter with `submitKey="mod-enter"`). The chat composer
 * (`modules/chat/components/Composer.tsx`) draws the same frame; this is the plain field for other
 * screens and the agent page.
 */
export const ComposerField = forwardRef<HTMLTextAreaElement, ComposerFieldProps>(function ComposerField(
  {
    value,
    onChange,
    onSubmit,
    sendLabel,
    sendTitle,
    sending = false,
    canSend: allowed = true,
    start,
    fieldClassName,
    className,
    disabled,
    onKeyDown,
    layout = 'row',
    tools,
    send,
    submitKey = 'enter',
    sendTestId,
    ...rest
  },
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
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (submitKey === 'mod-enter' ? e.metaKey || e.ctrlKey : !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  return (
    <ComposerFrame
      layout={layout}
      disabled={disabled}
      className={fieldClassName}
      start={start}
      tools={tools}
      field={
        <textarea
          ref={inner}
          rows={1}
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          onKeyDown={keyDown}
          className={cn(composerTextareaClass(layout), className)}
          {...rest}
        />
      }
      send={send ?? <ComposerSendButton canSend={canSend} sending={sending} label={sendLabel} title={sendTitle} onClick={submit} testId={sendTestId} />}
    />
  );
});
