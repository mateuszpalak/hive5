import { forwardRef, useId, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes } from 'react';
import { cn } from './cn';

export type ControlSize = 'sm' | 'md' | 'lg' | 'xl';
const HEIGHT: Record<ControlSize, string> = {
  sm: 'h-control-sm px-2',
  md: 'h-control-md',
  lg: 'h-control-lg',
  xl: 'h-control-xl px-3 text-base',
};

const control =
  'w-full rounded-sm border border-line-strong bg-panel px-2.5 text-sm text-ink placeholder:text-subtle transition-[border-color,box-shadow] focus:border-honey focus:shadow-ring-honey focus:outline-none disabled:opacity-60 aria-[invalid=true]:border-danger';

export const Input = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { controlSize?: ControlSize }>(function Input({ className, controlSize = 'md', ...rest }, ref) {
  return <input ref={ref} className={cn(control, HEIGHT[controlSize], className)} {...rest} />;
});

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaHTMLAttributes<HTMLTextAreaElement>>(function Textarea({ className, ...rest }, ref) {
  return <textarea ref={ref} className={cn(control, 'min-h-13 py-2 leading-[1.45]', className)} {...rest} />;
});

export const Select = forwardRef<HTMLSelectElement, SelectHTMLAttributes<HTMLSelectElement> & { controlSize?: ControlSize }>(function Select(
  { className, controlSize = 'md', children, ...rest },
  ref,
) {
  return (
    <select ref={ref} className={cn(control, HEIGHT[controlSize], 'select-chevron pr-7', className)} {...rest}>
      {children}
    </select>
  );
});

export interface FieldProps {
  label: ReactNode;
  help?: ReactNode;
  error?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: (props: { id: string; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) => ReactNode;
}

export function Field({ label, help, error, action, className, children }: FieldProps) {
  const id = useId();
  const describedBy = error || help ? `${id}-desc` : undefined;
  return (
    <div className={cn('space-y-1.5', className)}>
      <div className={cn(action && 'flex min-h-control-sm items-center justify-between gap-2')}>
        <label htmlFor={id} className="block min-w-0 text-small font-medium text-ink">
          {label}
        </label>
        {action}
      </div>
      {children({ id, ...(error ? { 'aria-invalid': true } : {}), ...(describedBy ? { 'aria-describedby': describedBy } : {}) })}
      {(error || help) && (
        <p id={describedBy} className={cn('text-xs', error ? 'text-danger' : 'text-muted')}>
          {error ?? help}
        </p>
      )}
    </div>
  );
}

export type SwitchSize = 'sm' | 'md';
const SWITCH: Record<SwitchSize, { track: string; knob: string; on: string }> = {
  md: {
    track: "h-5 w-[34px] pointer-coarse:before:absolute pointer-coarse:before:-inset-x-[5px] pointer-coarse:before:-inset-y-3 pointer-coarse:before:content-['']",
    knob: 'size-4',
    on: 'translate-x-3.5',
  },
  sm: { track: 'h-4 w-[26px]', knob: 'size-3', on: 'translate-x-2.5' },
};

export function Switch({ checked, onChange, label, disabled, size = 'md' }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean; size?: SwitchSize }) {
  const s = SWITCH[size];
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn('relative shrink-0 rounded-full transition-colors disabled:opacity-50', s.track, checked ? 'bg-honey' : 'bg-raised ring-1 ring-line-strong ring-inset')}
    >
      <span className={cn('absolute top-0.5 left-0.5 rounded-full bg-white transition-transform duration-150 motion-reduce:transition-none', s.knob, checked && s.on)} />
    </button>
  );
}
