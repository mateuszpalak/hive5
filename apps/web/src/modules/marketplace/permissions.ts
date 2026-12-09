import type { MarketplaceActor } from '@hive/contracts';
import { useSession } from '@/shell';

export { canConfigureInstallation, canInstallMarketplaceItem, canManageInstallation, isAdminOnlyItem } from '@hive/contracts';

/** The signed-in person as the Marketplace permission rules (D74) see them. */
export function useMarketplaceActor(): MarketplaceActor {
  const { user, hasRole } = useSession();
  return { id: user.id, role: hasRole('owner') ? 'owner' : hasRole('admin') ? 'admin' : 'member' };
}
