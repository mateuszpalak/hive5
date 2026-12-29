import { useSession } from '@/shell';
import { useDevices } from './api';
import { runnersMessages } from './messages';

const { t } = runnersMessages;

export function useDevicesValue(): string | null {
  const { user } = useSession();
  const { data, isError } = useDevices();
  if (isError || !data) return null;
  const mine = data.filter((d) => d.ownerId === user.id && !d.revokedAt);
  if (mine.length === 0) return t('settings.noDevices');
  return `${t('settings.deviceCount', { count: mine.length })}, ${t('settings.onlineCount', { count: mine.filter((d) => d.online).length })}`;
}
