import { useTailscaleIntegration } from './api';
import { tailscaleMessages } from './messages';

const { t } = tailscaleMessages;

export function useTailscaleValue(): string | null {
  const { data, isError } = useTailscaleIntegration();
  if (isError || !data) return null;
  if (!data.installed) return t('value.notInstalled');
  if (!data.connected) return t('value.notConnected');
  return data.secretReadable ? t('value.connected') : t('value.reconnect');
}
