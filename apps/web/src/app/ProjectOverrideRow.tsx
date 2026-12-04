import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowRight, type LucideIcon } from 'lucide-react';
import { Spinner } from '@/ui';
import { projectMessages } from './project.messages';

/**
 * PLQ-602 (PLQ-596 h1): a read-only row of the project dialog (`project.settings` slot) that sums up
 * one project override kept in another settings tab (network allowlist, gate rules, stop rules) and
 * links to the tab where it is changed. The dialog shows every override of the project in one place;
 * each one is still edited only in its own tab.
 */
export function ProjectOverrideRow({
  icon: Icon,
  title,
  tab,
  search,
  state,
  children,
}: {
  icon: LucideIcon;
  /** the setting, also the name of its settings tab (used in "Change in …") */
  title: string;
  /** the settings tab (`?tab=`) where it is changed */
  tab: string;
  /** extra search params of that tab (e.g. a preselected project) */
  search?: Record<string, string>;
  state: 'loading' | 'error' | 'ready';
  /** the summary: chips or a short line */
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
