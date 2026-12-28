import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode, type TextareaHTMLAttributes } from 'react';
import { ArrowUp } from 'lucide-react';
import { Button } from './Button';
import { cn } from './cn';

export type ComposerLayout = 'bar' | 'row';

export function composerTextareaClass(layout: ComposerLayout): string {
  return cn(
    'max-h-[min(15rem,38dvh)] min-w-0 resize-none bg-transparent px-1 py-1 text-base leading-6 text-ink caret-honey outline-none placeholder:truncate placeholder:text-muted disabled:cursor-not-allowed max-md:text-[15px] pointer-coarse:py-2 pointer-coarse:text-[16px]',
    layout === 'bar' ? 'min-h-12 w-full max-md:min-h-0 max-md:py-[0.5625rem] max-md:pointer-coarse:py-[0.5625rem]' : 'min-h-control-sm flex-1 pointer-coarse:min-h-control-md',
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

const FRAME_EDGE = 'border border-line-strong bg-panel transition-[border-color,box-shadow] duration-150 focus-within:border-[color-mix(in_srgb,var(--color-ink)_26%,transparent)]';

export function ComposerFrame({ layout, field, above, start, tools, send, disabled, highlight, className }: ComposerFrameProps) {
  const bar = layout === 'bar';
  return (
    <div
      className={cn(
        'min-h-control-field rounded-xl',
        bar ? cn(FRAME_EDGE, 'px-2.5 pt-2.5 pb-2 max-md:rounded-none max-md:border-0 max-md:bg-transparent max-md:p-0') : cn(FRAME_EDGE, 'p-1.5'),
        disabled ? 'opacity-60' : 'hover:border-[color-mix(in_srgb,var(--color-ink)_20%,transparent)]',
        highlight && 'border-honey shadow-ring-honey',
        className,
      )}
    >
      {above}
      {bar ? (
        <div
          className={cn(
            'grid grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-x-1.5 gap-y-1 [grid-template-areas:"field_field_field"_"start_tools_send"] max-md:gap-x-2 max-md:gap-y-2',
            tools ? 'max-md:[grid-template-areas:"tools_tools_tools"_"start_field_send"]' : 'max-md:[grid-template-areas:"start_field_send"]',
          )}
        >
          <div className="flex min-w-0 [grid-area:field] max-md:min-h-control-field max-md:items-center max-md:rounded-full max-md:border max-md:border-line-strong max-md:bg-bg max-md:px-3">
            {field}
          </div>
          <div className="contents" data-testid="composer-bar">
            {start && <div className="flex items-center [grid-area:start] max-md:min-h-control-field">{start}</div>}
            <div className={cn('-m-0.5 flex min-w-0 items-center gap-1 overflow-x-auto p-0.5 [grid-area:tools] [scrollbar-width:none]', !tools && 'max-md:hidden')} data-testid="composer-tools">
              {tools}
            </div>
            <div className="flex items-center justify-end gap-1.5 [grid-area:send] max-md:min-h-control-field">{send}</div>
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
      className={cn('shrink-0 rounded-sm max-md:rounded-full', !canSend && 'bg-selected text-subtle disabled:opacity-100')}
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
  allowEmpty?: boolean;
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
    allowEmpty = false,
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
  const canSend = allowed && !disabled && (allowEmpty || value.trim().length > 0);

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
