import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Download, Laptop, Link2, Server } from 'lucide-react';
import { defineMessages, platform, useSession, type OnboardingStepSlotProps } from '@/shell';
import { DESKTOP_DOWNLOAD_URL } from './AddDevice';
import { Badge, Button, ListGroup, ListRow } from '@/ui';
import { useDevices } from './api';
import { AddVpsButton } from './AddVpsDialog';
import { PairThisDeviceDialog } from './ThisDevice';

const messages = defineMessages(
  'runners.onboarding',
  {
    thisComputer: 'This computer',
    thisComputerHelp: 'One click: the Hive5 app pairs this computer with your account and runs your agents here, in a sandbox.',
    useThis: 'Use this computer',
    desktop: 'The desktop app',
    desktopHelp: 'macOS, Windows and Linux. Install it, sign in and pick "Use this computer". This step ticks itself once it is paired.',
    download: 'Download',
    vps: 'Your own server (VPS)',
    vpsHelp: 'A Linux server keeps working while your laptop sleeps.',
    ready: 'Ready',
    online: 'Online',
    offline: 'Offline',
    yours: 'Your devices',
  },
  {
    thisComputer: 'Ten komputer',
    thisComputerHelp: 'Jedno kliknięcie: aplikacja Hive5 łączy ten komputer z Twoim kontem i uruchamia tu Twoje agenty, w piaskownicy.',
    useThis: 'Użyj tego komputera',
    desktop: 'Aplikacja na komputer',
    desktopHelp: 'macOS, Windows i Linux. Zainstaluj ją, zaloguj się i wybierz „Użyj tego komputera”. Ten krok zaznaczy się sam po sparowaniu.',
    download: 'Pobierz',
    vps: 'Twój serwer (VPS)',
    vpsHelp: 'Serwer z Linuksem pracuje, gdy laptop śpi.',
    ready: 'Gotowe',
    online: 'Online',
    offline: 'Offline',
    yours: 'Twoje urządzenia',
  },
);

/**
 * D76: the onboarding's "Add a device to run agents" step (slot `onboarding.device`). In the desktop
 * app with Hive5 Core: "Use this computer", the same one-click pairing as Settings → Devices. Elsewhere:
 * download the desktop app, or add a server (VPS) in place. The step ticks once one of my devices exists.
 */
export function OnboardingDeviceStep({ formId, onStatus, next }: OnboardingStepSlotProps) {
  const { t } = messages.useT();
  const { user } = useSession();
  const qc = useQueryClient();
  const devices = useDevices();
  const mine = (devices.data ?? []).filter((d) => d.ownerId === user.id && !d.revokedAt);
  const done = mine.length > 0;
  const [pairing, setPairing] = useState(false);
  const local = platform.core.available;
  useEffect(() => onStatus({ ready: done }), [done, onStatus]);
  // a desktop app paired elsewhere shows up here: look again every few seconds while nothing is paired
  useEffect(() => {
    if (done) return;
    const id = window.setInterval(() => void qc.invalidateQueries({ queryKey: ['runners'] }), 5000);
    return () => window.clearInterval(id);
  }, [done, qc]);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (done) next();
  };

  return (
    <form id={formId} onSubmit={submit} className="space-y-4">
      {done && (
        <section aria-label={t('yours')}>
          <ListGroup>
            {mine.map((d) => (
              <ListRow
                key={d.id}
                leading={<CircleCheck className="text-success" aria-hidden />}
                title={d.name}
                meta={<Badge tone={d.online ? 'success' : 'neutral'}>{d.online ? t('online') : t('offline')}</Badge>}
              />
            ))}
          </ListGroup>
        </section>
      )}
      {!done && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {local ? (
            <Option
              icon={<Laptop />}
              title={t('thisComputer')}
              help={t('thisComputerHelp')}
              action={
                <Button variant="primary" icon={<Link2 className="size-4" />} onClick={() => setPairing(true)}>
                  {t('useThis')}
                </Button>
              }
            />
          ) : (
            <Option
              icon={<Download />}
              title={t('desktop')}
              help={t('desktopHelp')}
              action={
                <Button variant="primary" icon={<Download className="size-4" />} onClick={() => void platform.openExternal(DESKTOP_DOWNLOAD_URL)}>
                  {t('download')}
                </Button>
              }
            />
          )}
          <Option icon={<Server />} title={t('vps')} help={t('vpsHelp')} action={<AddVpsButton />} />
        </ul>
      )}
      {pairing && <PairThisDeviceDialog onClose={() => setPairing(false)} onDone={() => void qc.invalidateQueries({ queryKey: ['runners'] })} />}
    </form>
  );
}

function Option({ icon, title, help, action }: { icon: ReactNode; title: string; help: string; action: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 rounded-xl bg-fill p-4">
      <p className="flex items-center gap-2 text-sm font-medium">
        <span className="text-muted [&>svg]:size-4">{icon}</span>
        {title}
      </p>
      <p className="flex-1 text-xs text-pretty text-muted">{help}</p>
      <div>{action}</div>
    </li>
  );
}
