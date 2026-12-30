import type { ReactNode } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Download, Laptop, Server } from 'lucide-react';
import { devicesResponseSchema, type Device } from '@hive/contracts';
import { api, platform, useSession } from '@/shell';
import { Button, cn } from '@/ui';
import { addDeviceMessages } from './add-device.messages';

const { t } = addDeviceMessages;

export const DESKTOP_DOWNLOAD_URL = 'https://hive5.run/#get';

export function ownDevices(devices: readonly Device[], userId: string): Device[] {
  return devices.filter((d) => d.ownerId === userId && !d.revokedAt);
}

export function useMyDevicesQuery(): { devices: Device[] | null; loading: boolean } {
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
  return { devices: q.data ? ownDevices(q.data, user.id) : null, loading: q.isPending };
}

export function useMyDevices(): Device[] | null {
  return useMyDevicesQuery().devices;
}

export function DownloadDesktopButton({ size = 'md', primary = true }: { size?: 'sm' | 'md'; primary?: boolean }) {
  return (
    <Button
      size={size}
      variant={primary ? 'primary' : 'outline'}
      title={t('option.desktopHelp')}
      icon={<Download className="size-4" />}
      onClick={() => void platform.openExternal(DESKTOP_DOWNLOAD_URL)}
    >
      {t('option.desktop')}
    </Button>
  );
}

export function AddDeviceActions({ size = 'sm', primary = true, children }: { size?: 'sm' | 'md'; primary?: boolean; children?: ReactNode }) {
  const navigate = useNavigate();
  const desktop = platform.kind === 'desktop';
  const devices = () => void navigate({ to: '/settings', search: { tab: 'devices' } as never });
  return (
    <div className="flex flex-wrap gap-2">
      {desktop ? (
        <Button size={size} variant={primary ? 'primary' : 'outline'} title={t('option.thisComputerHelp')} icon={<Laptop className="size-4" />} onClick={devices}>
          {t('option.thisComputer')}
        </Button>
      ) : (
        <DownloadDesktopButton size={size} primary={primary} />
      )}
      <Button
        size={size}
        variant="outline"
        title={t('option.vpsHelp')}
        icon={<Server className="size-4" />}
        onClick={() => void navigate({ to: '/settings', search: { tab: 'devices', addVps: 1 } as never })}
      >
        {t('option.vps')}
      </Button>
      {children}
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
