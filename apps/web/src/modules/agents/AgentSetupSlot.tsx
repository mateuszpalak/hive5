import { lazy, Suspense } from 'react';
import { useSession, type AgentDmSlotProps } from '@/shell';

const AgentSetupDmCard = lazy(() => import('./AgentSetup').then((m) => ({ default: m.AgentSetupDmCard })));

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
