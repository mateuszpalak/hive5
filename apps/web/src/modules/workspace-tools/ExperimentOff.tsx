import { Link } from '@tanstack/react-router';
import { FlaskConical, MonitorSmartphone } from 'lucide-react';
import { buttonClass, EmptyState } from '@/ui';

const ICON = 'size-4';

export function ExperimentOff({ title, hint, openExperimental, openDevices }: { title: string; hint: string; openExperimental: string; openDevices: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <EmptyState
        className="flex-1"
        icon={<FlaskConical />}
        title={title}
        description={hint}
        action={
          <>
            <Link to="/settings" search={{ tab: 'experimental' } as never} className={buttonClass({ variant: 'primary' })}>
              <FlaskConical className={ICON} aria-hidden />
              {openExperimental}
            </Link>
            <Link to="/settings" search={{ tab: 'devices' } as never} className={buttonClass()}>
              <MonitorSmartphone className={ICON} aria-hidden />
              {openDevices}
            </Link>
          </>
        }
      />
    </div>
  );
}
