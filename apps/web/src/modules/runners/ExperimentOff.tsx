import { Link } from '@tanstack/react-router';
import { FlaskConical, MonitorSmartphone } from 'lucide-react';
import { EmptyState } from '@/ui';

const linkClass = 'inline-flex h-control-md items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent';

/**
 * The page of an experimental local-session integration (herdr, Orca, Rex) while it is off. Two
 * steps turn it on: the feature in Settings → Experimental, then the integration for a device in
 * Settings → Devices (PLQ-598), so the page links to both.
 */
export function ExperimentOff({ title, hint, openExperimental, openDevices }: { title: string; hint: string; openExperimental: string; openDevices: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <EmptyState
        icon={<FlaskConical />}
        title={title}
        description={hint}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Link to="/settings" search={{ tab: 'experimental' } as never} className={linkClass}>
              <FlaskConical className="size-4" aria-hidden />
              {openExperimental}
            </Link>
            <Link to="/settings" search={{ tab: 'devices' } as never} className={linkClass}>
              <MonitorSmartphone className="size-4" aria-hidden />
              {openDevices}
            </Link>
          </div>
        }
      />
    </div>
  );
}
