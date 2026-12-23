import type { MarketplaceActor } from '@hive/contracts';
import { useSession } from '@/shell';

export { canConfigureInstallation, canInstallMarketplaceItem, canManageInstallation, canUpdateInstallation, isAdminOnlyItem, isPermanentItem } from '@hive/contracts';

export function useMarketplaceActor(): MarketplaceActor {
  const { user, hasRole } = useSession();
  return { id: user.id, role: hasRole('owner') ? 'owner' : hasRole('admin') ? 'admin' : 'member' };
}
