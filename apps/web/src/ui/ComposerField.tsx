import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';

export type ComposerLayout = 'bar' | 'row';

export function composerTextareaClass(layout: ComposerLayout): string {
  return cn(
    'max-h-[min(15rem,38dvh)] min-w-0 resize-none bg-transparent px-1.5 py-1 text-[15px] leading-6 text-fg caret-ring outline-none placeholder:truncate placeholder:text-subtle disabled:cursor-not-allowed pointer-coarse:py-2 pointer-coarse:text-base',
    layout === 'bar' ? 'min-h-12 w-full px-2.5 pt-1.5' : 'min-h-control-sm flex-1 pointer-coarse:min-h-control-md',
  );
}

export interface ComposerFrameProps {
  layout: ComposerLayout;
  field: ReactNode;
  above?: ReactNode;
  start?: ReactNode;
  tools?: ReactNode;
  send: ReactNode;
  disabled?: boolean;
  highlight?: boolean;
  className?: string;
}

export function ComposerFrame({ layout, field, above, start, tools, send, disabled, highlight, className }: ComposerFrameProps) {
  return (
    <div
      className={cn(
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
  onSubmit(): void;
  sendLabel: string;
  sendTitle?: string;
  sending?: boolean;
  canSend?: boolean;
  start?: ReactNode;
  fieldClassName?: string;
  layout?: ComposerLayout;
  tools?: ReactNode;
  send?: ReactNode;
  submitKey?: 'enter' | 'mod-enter';
  sendTestId?: string;
}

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
