import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, type LucideIcon } from 'lucide-react';
import { Spinner } from '@/ui';
import { projectMessages } from './project.messages';

export function ProjectOverrideRow({
  icon: Icon,
  title,
  tab,
  search,
  state,
  children,
}: {
  icon: LucideIcon;
  title: string;
  tab: string;
  search?: Record<string, string>;
  state: 'loading' | 'error' | 'ready';
  children?: ReactNode;
}) {
  const { t } = projectMessages.useT();
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-2 border-t border-border pt-4 sm:flex-row sm:items-start sm:gap-4">
      <div className="min-w-0 flex-1 space-y-1.5">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Icon className="size-4 shrink-0 text-muted" aria-hidden />
          {title}
        </h3>
        {state === 'loading' ? <Spinner className="text-muted" /> : state === 'error' ? <p className="text-xs text-muted">{t('overrides.loadFailed')}</p> : children}
      </div>
      <Link
        to="/settings"
        search={{ tab, ...search } as never}
        className="inline-flex min-h-control-sm shrink-0 items-center gap-1 self-start rounded-md text-sm font-medium text-link hover:text-link-hover hover:underline focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none pointer-coarse:min-h-10"
      >
        {t('overrides.change', { place: title })}
        <ArrowRight className="size-4" aria-hidden />
      </Link>
    </section>
  );
}
