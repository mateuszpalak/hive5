import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { cn } from './cn';
import { Spinner } from './Spinner';

export type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'danger';
export type ButtonSize = 'sm' | 'md' | 'lg' | 'icon' | 'icon-sm';

const variants: Record<ButtonVariant, string> = {
  // matte felt honey with a stitched seam (btn-felt in styles.css); sinks in on press instead of glowing
  primary: 'btn-felt',
  secondary: 'bg-surface-2 text-fg ring-1 ring-inset ring-border hover:bg-surface-3',
  outline: 'border border-border-strong bg-surface text-fg hover:bg-surface-2',
  ghost: 'text-muted hover:bg-hover hover:text-fg',
  danger: 'bg-danger-solid text-white shadow-sm hover:brightness-110',
};

/**
 * W4 / D68: three control heights (styles.css `--control-sm|md|lg` = 24 / 28 / 32 px with a mouse,
 * 40 / 40 / 48 on touch screens, so every tap target stays ≥ 40 px); `lg` is for the screen's main action.
 */
const sizes: Record<ButtonSize, string> = {
  sm: 'h-control-sm px-2 text-sm gap-1 rounded-md pointer-coarse:px-3',
  md: 'h-control-md px-3 text-sm gap-1.5 rounded-lg',
  lg: 'h-control-lg px-4 text-sm gap-2 rounded-lg',
  icon: 'size-control-md rounded-lg',
  'icon-sm': 'size-control-sm rounded-md',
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
        'inline-flex shrink-0 select-none items-center justify-center font-medium transition-[color,background-color,border-color,box-shadow,filter,scale,translate] duration-(--motion-normal) ease-sharp active:scale-[0.98] active:duration-(--motion-instant) motion-reduce:active:scale-100 disabled:pointer-events-none disabled:opacity-50',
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
