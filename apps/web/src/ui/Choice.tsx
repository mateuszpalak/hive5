import type { ButtonHTMLAttributes, ReactNode } from 'react';
import { cn } from './cn';

export interface ChoiceProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onChange' | 'role'> {
  checked: boolean;
  onChange: (checked: boolean) => void;
  multiple?: boolean;
  layout?: 'card' | 'row';
  unavailable?: boolean;
  children: ReactNode;
}

const LAYOUT = {
  card: 'flex-col gap-2.5 rounded-xl p-3.5 aria-checked:bg-panel aria-checked:shadow-ring-honey',
  row: 'h-10 items-center gap-2.5 rounded-md px-2.5 aria-checked:bg-waiting',
} as const;

export function Choice({ checked, onChange, multiple = false, layout = 'card', unavailable = false, className, children, ...rest }: ChoiceProps) {
  return (
    <button
      type="button"
      role={multiple ? 'checkbox' : 'radio'}
      aria-checked={checked}
      aria-disabled={unavailable || undefined}
      onClick={() => {
        if (!unavailable) onChange(multiple ? !checked : true);
      }}
      className={cn(
        'flex w-full border border-line-strong bg-transparent text-left text-ink transition-[border-color,background-color,box-shadow] duration-(--motion-normal) hover:border-muted aria-checked:border-honey',
        'aria-disabled:cursor-not-allowed aria-disabled:border-line aria-disabled:opacity-55 aria-disabled:hover:border-line',
        LAYOUT[layout],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
}
