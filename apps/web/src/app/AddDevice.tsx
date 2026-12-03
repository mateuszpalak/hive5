import { useEffect, useState, type ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Check, ChevronDown, Copy, Download, Laptop, Server, Terminal, X } from 'lucide-react';
import type { Device, DevicesResponse } from '@hive/contracts';
import { api } from '@/lib/api';
import { platform } from '@/platform';
import { Badge, Button, Card, cn, Collapse, toast } from '@/ui';
import { useSession } from './session';
import { deviceSetupMessages } from './devices.messages';

const { t } = deviceSetupMessages;

/** PLQ-577 (D60): where the desktop app is downloaded (the landing page's download section). */
export const DESKTOP_DOWNLOAD_URL = 'https://hive5.run/#get';

/** set by the first-run admin setup (PLQ-527) so the first screen offers this host as a runner (h3) */
const OFFER_HOST_KEY = 'hive5.offerHostRunner';
const hiddenKey = (orgId: string, userId: string) => `hive5.addDeviceHidden.${orgId}.${userId}`;

function readStorage(store: 'local' | 'session', key: string): string | null {
  try {
    return (store === 'local' ? window.localStorage : window.sessionStorage).getItem(key);
  } catch {
    return null;
  }
}
function writeStorage(store: 'local' | 'session', key: string, value: string | null): void {
  try {
    const s = store === 'local' ? window.localStorage : window.sessionStorage;
    if (value === null) s.removeItem(key);
    else s.setItem(key, value);
  } catch {
    // private mode / blocked storage: the card simply shows again
  }
}

/** The first admin was just created: the next screen offers registering this host as their runner (h3). */
export function markOfferHostRunner(): void {
  writeStorage('session', OFFER_HOST_KEY, '1');
}

/** Own devices that are not revoked (c1: only these run the person's agents). */
export function ownDevices(devices: readonly Device[], userId: string): Device[] {
  return devices.filter((d) => d.ownerId === userId && !d.revokedAt);
}

/**
 * The signed-in person's own devices (D60, c1). `null` while loading or when the server has no
 * runners module (then nothing about devices is shown). Shares the device list's cache prefix, so
 * pairing or revoking a device refreshes it.
 */
export function useMyDevices(): Device[] | null {
  const { org, user } = useSession();
  const q = useQuery({
    queryKey: ['runners', 'devices', org.id, 'own'] as const,
    queryFn: async (): Promise<Device[] | null> => {
      try {
        return (await api.get<DevicesResponse>('/api/runners/devices')).devices;
      } catch {
        return null; // runners module not installed
      }
    },
    staleTime: 30_000,
  });
  return q.data ? ownDevices(q.data, user.id) : null;
}

/** The runner install command for this server's host (docs/RUNNER-VPS.md, "Runner on the server's own host"). */
export function hostRunnerCommand(serverUrl: string): string {
  const url = serverUrl.replace(/\/+$/, '');
  return `curl -fsSL https://hive5.run/runner.sh | sudo sh -s -- --server ${url} --install-deps`;
}

export const HOST_LOGIN_COMMAND = 'sudo -iu hive5 claude';

function CopyLine({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-2 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 font-mono text-xs break-all">{text}</code>
      <Button
        size="sm"
        variant="ghost"
        icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(
            () => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            },
            () => toast.error(t('copy')),
          )
        }
      >
        {copied ? t('copied') : t('copy')}
      </Button>
    </div>
  );
}

/** h3: the steps that register this server's host as the person's own runner. */
export function HostRunnerSteps({ className }: { className?: string }) {
  const navigate = useNavigate();
  const command = hostRunnerCommand(platform.absoluteUrl('/'));
  return (
    <div className={cn('space-y-3 text-sm', className)} data-testid="host-runner-steps">
      <p className="text-muted">{t('host.intro')}</p>
      <ol className="list-decimal space-y-3 pl-5">
        <li className="space-y-1.5">
          <p>{t('host.step1')}</p>
          <CopyLine text={command} />
        </li>
        <li>{t('host.step2')}</li>
        <li className="space-y-1.5">
          <p>{t('host.step3')}</p>
          <CopyLine text={HOST_LOGIN_COMMAND} />
        </li>
        <li>{t('host.step4')}</li>
      </ol>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings', search: { tab: 'devices' } as never })}>
          {t('host.openDevices')}
        </Button>
        <span className="text-xs text-muted">{t('host.docs')}</span>
      </div>
    </div>
  );
}

/** The two ways to add a device: the desktop app (or this computer, in the app) and "Add server (VPS)". */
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

/**
 * D60 (a1), PLQ-577: inline under a run that cannot start because the person has no device
 * ("no_device"): one line and the two ways to add one. Renders nothing when the person has a device.
 */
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
    <li className="flex flex-col gap-2 rounded-lg border border-border bg-surface-2 p-3">
      <p className="flex items-center gap-2 text-sm font-medium">
        <span className="text-muted [&>svg]:size-4">{icon}</span>
        {title}
      </p>
      <p className="flex-1 text-xs text-muted">{help}</p>
      <div>{action}</div>
    </li>
  );
}

/**
 * D60 (a1, h3), PLQ-577: "Add a device" for a person without any device of their own (the
 * dashboard). The desktop app, "Add server (VPS)" and, for admins, this server's host as their
 * runner (open right after the first admin was created). Hidden per person once dismissed.
 */
export function AddDeviceCard({ className }: { className?: string }) {
  const { org, user, hasRole } = useSession();
  const mine = useMyDevices();
  const navigate = useNavigate();
  const admin = hasRole('admin');
  const [fresh] = useState(() => readStorage('session', OFFER_HOST_KEY) === '1');
  const [hidden, setHidden] = useState(() => readStorage('local', hiddenKey(org.id, user.id)) === '1');
  const [hostOpen, setHostOpen] = useState(fresh && admin);
  const hasDevice = Boolean(mine && mine.length > 0);
  // the offer is shown once: a device was added, or the person saw it
  useEffect(() => {
    if (fresh && hasDevice) writeStorage('session', OFFER_HOST_KEY, null);
  }, [fresh, hasDevice]);
  if (!mine || hasDevice || (hidden && !fresh)) return null;
  const desktop = platform.kind === 'desktop';
  const hide = () => {
    writeStorage('local', hiddenKey(org.id, user.id), '1');
    writeStorage('session', OFFER_HOST_KEY, null);
    setHidden(true);
  };
  return (
    <Card className="mb-4 sm:mb-5" data-testid="add-device-card">
      <div className={cn('space-y-4 p-4', className)}>
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="flex flex-wrap items-center gap-2 font-display text-[15px] font-bold">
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
            <div id="host-runner" className="rounded-lg border border-border p-3">
              <h3 className="mb-2 text-sm font-semibold">{t('host.title')}</h3>
              <HostRunnerSteps />
            </div>
          </Collapse>
        )}
      </div>
    </Card>
  );
}
