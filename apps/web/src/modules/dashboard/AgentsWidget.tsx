import type { DashboardAgentItem } from '@hive/contracts';
import { LocalSessionsSection } from './LocalSessions';
import { WorkingNow } from './WorkingNow';

export function AgentsWidget({ agents }: { agents: DashboardAgentItem[] }) {
  return (
    <div className="flex flex-col gap-8">
      <WorkingNow agents={agents} />
      <LocalSessionsSection />
      <LocalSessionsSection source="orca" />
      <LocalSessionsSection source="rex" />
    </div>
  );
}
