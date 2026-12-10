import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Download, Laptop, Server, Terminal, X } from 'lucide-react';
import { devicesResponseSchema, type Device } from '@hive/contracts';
import { api, clearHostRunnerOffer, hostRunnerOffer, ModuleSlot, platform, useSession } from '@/shell';
import { Badge, Button, cn, Collapse } from '@/ui';
import { addDeviceMessages } from './add-device.messages';

const { t } = addDeviceMessages;

export const DESKTOP_DOWNLOAD_URL = 'https://hive5.run/#get';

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

function offeredSshHost(): string | undefined {
  return hostRunnerOffer()?.sshHost;
}

export function ownDevices(devices: readonly Device[], userId: string): Device[] {
  return devices.filter((d) => d.ownerId === userId && !d.revokedAt);
}

export function useMyDevices(): Device[] | null {
  const { org, user } = useSession();
  const q = useQuery({
    queryKey: ['runners', 'devices', org.id, 'own'] as const,
    queryFn: async (): Promise<Device[] | null> => {
      try {
        return (await api.get('/api/runners/devices', devicesResponseSchema)).devices;
      } catch {
        return null;
      }
    },
    staleTime: 30_000,
  });
  return q.data ? ownDevices(q.data, user.id) : null;
}

export function AddDeviceActions({ size = 'sm' }: { size?: 'sm' | 'md' }) {
  const navigate = useNavigate();
  const desktop = platform.kind === 'desktop';
  const devices = () => void navigate({ to: '/settings', search: { tab: 'devices' } as never });
  return (
    <div className="flex flex-wrap gap-2">
      {desktop ? (
        <Button size={size} variant="primary" icon={<Laptop className="size-4" />} onClick={devices}>
          {t('option.thisComputer')}
        </Button>
      ) : (
        <Button size={size} variant="primary" icon={<Download className="size-4" />} onClick={() => void platform.openExternal(DESKTOP_DOWNLOAD_URL)}>
          {t('option.desktop')}
        </Button>
      )}
      <Button size={size} variant="outline" icon={<Server className="size-4" />} onClick={() => void navigate({ to: '/settings', search: { tab: 'devices', addVps: 1 } as never })}>
        {t('option.vps')}
      </Button>
    </div>
  );
}

export function NoDeviceHint({ className }: { className?: string }) {
  const mine = useMyDevices();
  if (!mine || mine.length > 0) return null;
  return (
    <div className={cn('flex flex-wrap items-center gap-x-3 gap-y-2 text-sm', className)} data-testid="no-device-hint">
      <span className="min-w-0 flex-1 text-muted">{t('noDevice.inline')}</span>
      <AddDeviceActions />
    </div>
  );
}

function Option({ icon, title, help, action }: { icon: ReactNode; title: string; help: string; action: ReactNode }) {
  return (
    <li className="flex flex-col gap-2 rounded-lg bg-fill p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <span className="text-muted [&>svg]:size-4">{icon}</span>
        {title}
      </p>
      <p className="flex-1 text-xs text-muted">{help}</p>
      <div>{action}</div>
    </li>
  );
}

export function AddDeviceCard({ className }: { className?: string }) {
  const { org, user, hasRole } = useSession();
  const mine = useMyDevices();
  const navigate = useNavigate();
  const admin = hasRole('admin');
  const [fresh] = useState(() => hostRunnerOffer() !== null);
  const [sshHost] = useState(offeredSshHost);
  const [hidden, setHidden] = useState(() => readHidden(hiddenKey(org.id, user.id)));
  const [hostOpen, setHostOpen] = useState(fresh && admin);
  const hasDevice = Boolean(mine && mine.length > 0);
  const [keepHost, setKeepHost] = useState(false);
  useEffect(() => {
    if (admin && hostOpen && mine && !hasDevice) setKeepHost(true);
  }, [admin, hostOpen, mine, hasDevice]);
  useEffect(() => {
    if (fresh && hasDevice) clearHostRunnerOffer();
  }, [fresh, hasDevice]);
  if (!mine) return null;
  if (hasDevice) {
    if (!keepHost) return null;
    return (
      <section className="card-quiet mb-4 sm:mb-5" data-testid="add-device-card">
        <div className={cn('space-y-2 p-4', className)}>
          <div className="flex items-start gap-3">
            <h2 className="min-w-0 flex-1 text-[15px] font-semibold">{t('host.title')}</h2>
            <Button size="icon-sm" variant="ghost" aria-label={t('card.hideLabel')} title={t('card.hide')} icon={<X className="size-4" />} onClick={() => setKeepHost(false)} />
          </div>
          <ModuleSlot name="devices.hostRunner" props={sshHost ? { sshHost } : {}} />
        </div>
      </section>
    );
  }
  if (hidden && !fresh) return null;
  const desktop = platform.kind === 'desktop';
  const hide = () => {
    writeHidden(hiddenKey(org.id, user.id));
    clearHostRunnerOffer();
    setHidden(true);
  };
  return (
    <section className="card-quiet mb-4 sm:mb-5" data-testid="add-device-card">
      <div className={cn('space-y-4 p-4', className)}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="flex flex-wrap items-center gap-2 text-[15px] font-semibold">
              {fresh ? t('card.readyTitle') : t('card.title')}
              <Badge tone="warning">{t('wait.chipBlocked')}</Badge>
            </h2>
            <p className="mt-1 text-sm text-muted">{fresh ? t('card.readyBody') : t('card.body')}</p>
          </div>
          <Button size="icon-sm" variant="ghost" aria-label={t('card.hideLabel')} title={t('card.hide')} icon={<X className="size-4" />} onClick={hide} />
        </div>
        <ul className={cn('grid gap-3', admin ? 'sm:grid-cols-3' : 'sm:grid-cols-2')}>
          {desktop ? (
            <Option
              icon={<Laptop />}
              title={t('option.thisComputer')}
              help={t('option.thisComputerHelp')}
              action={
                <Button size="sm" variant="primary" onClick={() => void navigate({ to: '/settings', search: { tab: 'devices' } as never })}>
                  {t('option.thisComputer')}
                </Button>
              }
            />
          ) : (
            <Option
              icon={<Download />}
              title={t('option.desktop')}
              help={t('option.desktopHelp')}
              action={
                <Button size="sm" variant="primary" icon={<Download className="size-4" />} onClick={() => void platform.openExternal(DESKTOP_DOWNLOAD_URL)}>
                  {t('option.desktop')}
                </Button>
              }
            />
          )}
          <Option
            icon={<Server />}
            title={t('option.vps')}
            help={t('option.vpsHelp')}
            action={
              <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings', search: { tab: 'devices', addVps: 1 } as never })}>
                {t('option.vps')}
              </Button>
            }
          />
          {admin && (
            <Option
              icon={<Terminal />}
              title={t('option.host')}
              help={t('option.hostHelp')}
              action={
                <Button
                  size="sm"
                  variant={fresh ? 'primary' : 'outline'}
                  aria-expanded={hostOpen}
                  aria-controls="host-runner"
                  icon={<ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', hostOpen && 'rotate-180')} />}
                  onClick={() => setHostOpen((o) => !o)}
                >
                  {t('host.title')}
                </Button>
              }
            />
          )}
        </ul>
        {admin && (
          <Collapse open={hostOpen}>
            <div id="host-runner" className="rounded-lg border border-border-faint p-3">
              <h3 className="mb-2 text-sm font-semibold">{t('host.title')}</h3>
              <ModuleSlot name="devices.hostRunner" props={sshHost ? { sshHost } : {}} />
            </div>
          </Collapse>
        )}
      </div>
    </section>
  );
}
