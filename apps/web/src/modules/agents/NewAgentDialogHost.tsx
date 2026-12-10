import { lazy, Suspense } from 'react';
import { closeNewAgent, useNewAgentRequest } from './team-templates';

const NewAgentDialog = lazy(() => import('./NewAgentDialog').then((m) => ({ default: m.NewAgentDialog })));

export function NewAgentDialogHost() {
  const request = useNewAgentRequest();
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <NewAgentDialog request={request} onClose={closeNewAgent} />
    </Suspense>
  );
}
