import type { ReactNode } from 'react';
import { Link, useMatches, useRouter } from '@tanstack/react-router';
import { Blocks } from 'lucide-react';
import { useModulesOff } from '@/lib/org-modules';
import { Button, EmptyState } from '@/ui';
import { moduleSwitchTab } from './feature-modules';
import { useSession } from './session';
import { moduleName, modulesMessages } from './modules.messages';

const routeModules = new WeakMap<object, string>();

export function tagModuleRoutes<R extends object>(moduleId: string, routes: readonly R[]): R[] {
  for (const r of routes) routeModules.set(r, moduleId);
  return [...routes];
}

export function useOffModuleRoute(): string | null {
  const off = useModulesOff();
  const router = useRouter();
  const routeIds = useMatches({ select: (matches) => matches.map((m) => m.routeId as string) });
  if (!off.size) return null;
  const byId = router.routesById as Record<string, object | undefined>;
  for (const id of routeIds) {
    const route = byId[id];
    const owner = route && routeModules.get(route);
    if (owner && off.has(owner)) return owner;
  }
  return null;
}

export function ModuleRouteGate({ children }: { children: ReactNode }) {
  const off = useOffModuleRoute();
  return off ? <ModuleOffPage moduleId={off} /> : <>{children}</>;
}

export function ModuleOffPage({ moduleId }: { moduleId: string }) {
  const { t } = modulesMessages.useT();
  const { hasRole } = useSession();
  const admin = hasRole('admin');
  return (
    <EmptyState
      className="h-full"
      icon={<Blocks />}
      title={t('offPage.title', { name: moduleName(moduleId) })}
      description={admin ? t('offPage.admin') : t('offPage.member')}
      action={
        <>
          {admin && (
            <Link to="/settings" search={{ tab: moduleSwitchTab(moduleId) } as never}>
              <Button variant="primary">{t('offPage.settings')}</Button>
            </Link>
          )}
          <Link to="/">
            <Button>{t('offPage.home')}</Button>
          </Link>
        </>
      }
    />
  );
}
