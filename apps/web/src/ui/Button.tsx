import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

const variants: Record<ButtonVariant, string> = {
  // matte felt honey with a stitched seam (btn-felt in styles.css); sinks in on press instead of glowing
  primary: 'btn-felt',
  secondary: 'bg-surface-2 text-fg ring-1 ring-inset ring-border/60 hover:bg-surface-3',
  outline: 'border border-border bg-surface text-fg shadow-raised hover:bg-surface-2 hover:border-subtle/40',
  ghost: 'text-muted hover:bg-surface-2 hover:text-fg',
  danger: 'bg-danger-solid text-white shadow-sm hover:brightness-110',
};

/**
 * W4 — three control heights (styles.css `--control-sm|md|lg` = 32 / 40 / 48 px). `sm` and `icon-sm`
 * grow to 40 on touch screens so every tap target stays ≥ 40 px; `lg` is for the screen's main action.
 */
const sizes: Record<ButtonSize, string> = {
  sm: 'h-control-sm px-3 text-sm gap-1.5 rounded-lg pointer-coarse:h-control-md',
  md: 'h-control-md px-4 text-sm gap-2 rounded-lg',
  lg: 'h-control-lg px-5 text-base gap-2 rounded-xl',
  icon: 'size-control-md rounded-lg',
  'icon-sm': 'size-control-sm rounded-lg pointer-coarse:size-control-md',
};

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
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      className={cn(
        'inline-flex shrink-0 select-none items-center justify-center font-medium transition-[color,background-color,border-color,box-shadow,filter,scale,translate] duration-150 ease-out active:scale-[0.98] active:duration-75 disabled:pointer-events-none disabled:opacity-50',
        variants[variant],
        sizes[size],
        className,
      )}
      {...rest}
    >
      {loading ? <Spinner className="size-4" /> : icon}
      {children}
    </button>
  );
});
