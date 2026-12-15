import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'neutral' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'xl' | 'icon' | 'icon-sm';

const variants: Record<ButtonVariant, string> = {
  primary: 'btn-primary',
  neutral: 'bg-ink text-bg hover:bg-ink/88',
  secondary: 'border border-line-strong bg-transparent text-ink hover:bg-selected',
  outline: 'border border-line-strong bg-transparent text-ink hover:bg-selected',
  ghost: 'text-muted hover:bg-selected hover:text-ink',
  danger: 'bg-danger-solid text-white hover:brightness-110',
};

const sizes: Record<ButtonSize, string> = {
  sm: 'h-control-sm px-2 text-small gap-1 rounded-sm pointer-coarse:px-3',
  md: 'h-control-md px-3 text-small gap-1.5 rounded-sm',
  lg: 'h-control-lg px-3.5 text-sm gap-1.5 rounded-sm',
  xl: 'h-control-xl px-4 text-base gap-2 rounded-md',
  icon: 'size-control-md rounded-sm',
  'icon-sm': 'size-control-sm rounded-sm',
};

const BASE =
  'inline-flex shrink-0 select-none items-center justify-center font-medium transition-[color,background-color,border-color,box-shadow,filter,scale,translate] duration-(--motion-normal) ease-sharp active:scale-[0.98] active:duration-(--motion-instant) motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50';

export function buttonClass({ variant = 'secondary', size = 'md', className }: { variant?: ButtonVariant; size?: ButtonSize; className?: string | undefined } = {}): string {
  return cn(BASE, variants[variant], sizes[size], className);
}

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  icon?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', loading = false, icon, className, children, disabled, type = 'button', ...rest },
  ref,
) {
  return (
    <button ref={ref} type={type} disabled={disabled || loading} className={buttonClass({ variant, size, className })} {...rest}>
      {loading ? <Spinner className="size-4" /> : icon}
      {children}
    </button>
  );
});
