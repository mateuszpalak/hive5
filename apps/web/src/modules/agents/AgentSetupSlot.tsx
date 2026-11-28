import { lazy, Suspense } from 'react';
import { useSession, type AgentDmSlotProps } from '@/shell';

const AgentSetupDmCard = lazy(() => import('./AgentSetup').then((m) => ({ default: m.AgentSetupDmCard })));

/** `chat.dm.top`: the setup checklist of an agent I created in the dialog (loaded only when there is one). */
export function AgentSetupDmSlot(props: AgentDmSlotProps) {
  const { settings } = useSession();
  const state = settings.agentSetup?.[props.agentId];
  if (!state || state.dismissed) return null;
  return (
    <Suspense fallback={null}>
      <AgentSetupDmCard {...props} />
    </Suspense>
  );
}
