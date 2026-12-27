import { Link, useNavigate, useRouterState } from '@tanstack/react-router';
import { SidebarAddButton, useSession } from '@/shell';
import { cn } from '@/ui';
import { useAutomations } from './api';
import { TemplatesBlock } from './Templates';
import type { AutomationDef } from './types';
import { automationsMessages } from './messages';

const { t } = automationsMessages;

export function NewAutomationAction() {
  const navigate = useNavigate();
  return <SidebarAddButton label={t('newAutomation')} onClick={() => void navigate({ to: '/automations/new' })} />;
}

function dotClass(a: Pick<AutomationDef, 'enabled' | 'lastStatus'>): string {
  if (a.lastStatus === 'failed') return 'bg-danger';
  return a.enabled ? 'bg-done' : 'bg-idle';
}

function AutomationList({ openId, shown }: { openId: string; shown: AutomationDef[] }) {
  return (
    <section aria-label={t('nav')}>
      <h3 className="px-2 pb-1 text-xs font-medium text-subtle">{t('nav')}</h3>
      <ul className="space-y-px">
        {shown.map((a) => {
          const active = a.id === openId;
          return (
            <li key={a.id}>
              <Link
                to="/automations/$automationId"
                params={{ automationId: a.id }}
                aria-current={active ? 'page' : undefined}
                className={cn(
                  'flex min-h-7 items-center gap-2 rounded-sm px-2 text-sm transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:min-h-touch',
                  active ? 'bg-selected font-medium text-ink' : 'text-muted hover:bg-selected hover:text-ink',
                )}
              >
                <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', dotClass(a))} />
                <span className="min-w-0 flex-1 truncate">{a.name}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function useOpenAutomationId(): string | null {
  return useRouterState({
    select: (s) => {
      const id = /^\/automations\/([^/]+)/.exec(s.location.pathname)?.[1];
      return id && id !== 'new' ? id : null;
    },
  });
}

export function AutomationsPanelBlock() {
  const openId = useOpenAutomationId();
  const { project } = useSession();
  const shown = useAutomations().data?.filter((a) => !project || !a.projectId || a.projectId === project.id);
  return (
    <>
      {openId && !!shown?.length && <AutomationList openId={openId} shown={shown} />}
      <TemplatesBlock folded={shown?.length !== 0} />
    </>
  );
}
