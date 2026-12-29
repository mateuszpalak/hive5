import type { ReactNode } from 'react';
import { formatDateParts } from '@/shell';
import { cn } from '@/ui';
import { homeMessages } from './home.messages';
import { HOME_COLUMN } from './layout';

export type DayPart = 'morning' | 'afternoon' | 'evening';

export function dayPart(now: Date): DayPart {
  const h = now.getHours();
  if (h >= 5 && h < 12) return 'morning';
  if (h >= 12 && h < 18) return 'afternoon';
  return 'evening';
}

export function HomeGreeting({ name, actions, now = new Date() }: { name: string; actions?: ReactNode; now?: Date }) {
  const { t } = homeMessages.useT();
  return (
    <div className={cn(HOME_COLUMN, 'flex items-start gap-3')}>
      <div className="min-w-0 flex-1">
        <p className="text-small text-muted first-letter:uppercase">{formatDateParts(now, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        <h1 className="mt-0.5 truncate text-3xl max-sm:text-2xl">{t(`greeting.${dayPart(now)}`, { name })}</h1>
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}
