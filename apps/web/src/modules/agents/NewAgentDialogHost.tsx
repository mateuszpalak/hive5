import { lazy, Suspense } from 'react';
import { closeNewAgent, useNewAgentRequest } from './team-templates';

const NewAgentDialog = lazy(() => import('./NewAgentDialog').then((m) => ({ default: m.NewAgentDialog })));

/** Mounted once in the shell: the „Nowy agent” dialog, opened from anywhere with `openNewAgent()`. */
export function NewAgentDialogHost() {
  const request = useNewAgentRequest();
  if (!request) return null;
  return (
    <Suspense fallback={null}>
      <NewAgentDialog request={request} onClose={closeNewAgent} />
    </Suspense>
  );
}
