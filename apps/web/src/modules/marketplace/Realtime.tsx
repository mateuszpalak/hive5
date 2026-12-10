import { useQueryClient } from '@tanstack/react-query';
import { useSession, useWsEvent } from '@/shell';
import { mkKeys } from './api';

export function MarketplaceRealtime() {
  const qc = useQueryClient();
  const { org } = useSession();
  const refresh = () => void qc.invalidateQueries({ queryKey: mkKeys.all(org.id) });
  useWsEvent('marketplace.installed', refresh);
  useWsEvent('marketplace.updated', refresh);
  useWsEvent('marketplace.uninstalled', refresh);
  useWsEvent('marketplace.settings.updated', refresh);
  useWsEvent('marketplace.item.published', refresh);
  return null;
}
