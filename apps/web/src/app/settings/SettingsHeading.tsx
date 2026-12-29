import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ChevronLeft, Globe, User as UserIcon, Users, type LucideIcon } from 'lucide-react';
import type { SettingsScope } from '@/module-api';
import { Badge, cn } from '@/ui';
import { settingsMessages } from '../settings.messages';

const SCOPE_ICON: Readonly<Record<SettingsScope, LucideIcon>> = { personal: UserIcon, org: Users, mixed: Globe };

export function ScopeBadge({ scope }: { scope: SettingsScope }) {
  const Icon = SCOPE_ICON[scope];
  return (
    <Badge tone="neutral" title={settingsMessages.t(`scopeHint.${scope}`)} data-settings-scope={scope}>
      <Icon aria-hidden />
      {settingsMessages.t(`scope.${scope}`)}
    </Badge>
  );
}

export function SettingsBackLink({ tab, className, children }: { tab?: string; className?: string; children: ReactNode }) {
  return (
    <Link
      to="/settings"
      {...(tab ? { search: { tab } as never } : {})}
      className={cn(
        '-ml-1.5 inline-flex min-h-control-md items-center gap-1 rounded-md pr-2 text-sm font-medium text-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-touch',
        className,
      )}
    >
      <ChevronLeft className="size-4" aria-hidden />
      {children}
    </Link>
  );
}

export function SettingsHeading({ title, hint, scope, leading, actions }: { title: ReactNode; hint?: ReactNode; scope?: SettingsScope | null; leading?: ReactNode; actions?: ReactNode }) {
  return (
    <header className="mb-5 space-y-2">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        {leading}
        <div className="min-w-0 flex-1 basis-56">
          <h1 className="text-lg font-semibold tracking-tight text-ink sm:text-[22px] sm:leading-[30px]">{title}</h1>
          {hint && <p className="mt-0.5 text-sm text-pretty text-muted">{hint}</p>}
        </div>
        {actions}
      </div>
      {scope && (
        <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <ScopeBadge scope={scope} />
          <span className="text-pretty">{settingsMessages.t(`scopeHint.${scope}`)}</span>
        </p>
      )}
    </header>
  );
}
