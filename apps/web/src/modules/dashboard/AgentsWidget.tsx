import { LocalSessionsSection } from './LocalSessions';

export function AgentsWidget() {
  return (
    <div className="flex flex-col gap-6">
      <LocalSessionsSection />
      <LocalSessionsSection source="orca" />
      <LocalSessionsSection source="rex" />
    </div>
  );
}
