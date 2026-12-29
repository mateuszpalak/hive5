import { lazy, Suspense, useEffect, useRef } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { closeNewAutomation, useNewAutomationRequest } from './new-automation';

const NewAutomationDialog = lazy(() => import('./editor/NewAutomationDialog').then((m) => ({ default: m.NewAutomationDialog })));

function useCloseWhenThePageChanges() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const shown = useRef(pathname);
  useEffect(() => {
    if (shown.current === pathname) return;
    shown.current = pathname;
    closeNewAutomation();
  }, [pathname]);
}

export function NewAutomationHost() {
  const request = useNewAutomationRequest();
  useCloseWhenThePageChanges();
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <NewAutomationDialog template={request.template} onClose={closeNewAutomation} />
    </Suspense>
  );
}
