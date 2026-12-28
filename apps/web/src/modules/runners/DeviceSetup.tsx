import { useEffect, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { clearHostRunnerOffer, hostRunnerOffer, ModuleSlot, useSession, type DeviceSetup } from '@/shell';
import { Button, cn } from '@/ui';
import { AddDeviceActions, useMyDevicesQuery } from './AddDevice';
import { addDeviceMessages } from './add-device.messages';

const { t } = addDeviceMessages;

const HOST_STEPS_ID = 'host-runner';

const hiddenKey = (orgId: string, userId: string) => `hive5.addDeviceHidden.${orgId}.${userId}`;

function readHidden(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}
function writeHidden(key: string): void {
  try {
    window.localStorage.setItem(key, '1');
  } catch {}
}

function HostSteps({ onHide }: { onHide: () => void }) {
  const [sshHost] = useState(() => hostRunnerOffer()?.sshHost);
  return (
    <div id={HOST_STEPS_ID} className="border-t border-line px-4 py-3">
      <div className="mb-2 flex items-center gap-2">
        <h3 className="min-w-0 flex-1 text-sm font-semibold">{t('host.title')}</h3>
        <Button size="icon-sm" variant="ghost" aria-label={t('host.hide')} title={t('host.hide')} icon={<X className="size-4" />} onClick={onHide} />
      </div>
      <ModuleSlot name="devices.hostRunner" props={sshHost ? { sshHost } : {}} />
    </div>
  );
}

function HostToggle({ open, primary, onToggle }: { open: boolean; primary: boolean; onToggle: () => void }) {
  return (
    <Button
      size="sm"
      variant={primary ? 'primary' : 'outline'}
      title={t('option.hostHelp')}
      aria-expanded={open}
      aria-controls={open ? HOST_STEPS_ID : undefined}
      icon={<ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', open && 'rotate-180')} />}
      onClick={onToggle}
    >
      {t('option.host')}
    </Button>
  );
}

export function useDeviceSetup(): DeviceSetup {
  const { org, user, hasRole } = useSession();
  const { devices, loading } = useMyDevicesQuery();
  const admin = hasRole('admin');
  const storageKey = hiddenKey(org.id, user.id);
  const [serverJustInstalled, setServerJustInstalled] = useState(() => hostRunnerOffer() !== null);
  const [hidden, setHidden] = useState(() => readHidden(storageKey));
  const [hostOpen, setHostOpen] = useState(serverJustInstalled && admin);
  const [startedWithoutDevice, setStartedWithoutDevice] = useState(false);
  const hasDevice = devices ? devices.length > 0 : null;
  useEffect(() => {
    if (hostOpen && hasDevice === false) setStartedWithoutDevice(true);
  }, [hostOpen, hasDevice]);
  useEffect(() => {
    if (serverJustInstalled && hasDevice) clearHostRunnerOffer();
  }, [serverJustInstalled, hasDevice]);
  const showHostSteps = admin && hostOpen && (hasDevice === false || (hasDevice === true && startedWithoutDevice));
  return {
    loading,
    hasDevice,
    needed: hasDevice === false && (!hidden || serverJustInstalled),
    serverJustInstalled,
    actions: (
      <AddDeviceActions primary={!(serverJustInstalled && admin)}>{admin && <HostToggle open={hostOpen} primary={serverJustInstalled} onToggle={() => setHostOpen((o) => !o)} />}</AddDeviceActions>
    ),
    hostSteps: showHostSteps ? <HostSteps onHide={() => setHostOpen(false)} /> : null,
    hide: () => {
      writeHidden(storageKey);
      clearHostRunnerOffer();
      setHidden(true);
      setServerJustInstalled(false);
      setHostOpen(false);
    },
  };
}
