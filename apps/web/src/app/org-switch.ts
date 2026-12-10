import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { Me, UserSettings } from '@hive/contracts';
import { coreKeys } from '@/lib/query';

function keepAcrossOrgs(key: QueryKey): boolean {
  return key.length === coreKeys.me.length && key.every((part, i) => part === coreKeys.me[i]);
}

export interface OrgSwitchDeps {
  qc: QueryClient;
  setApiOrg(orgId: string): void;
  updateSettings(patch: Record<string, unknown>): Promise<void>;
  goHome(): Promise<void>;
}

export async function switchOrg(currentOrgId: string, orgId: string, deps: OrgSwitchDeps): Promise<void> {
  if (orgId === currentOrgId) return;
  await deps.goHome();
  deps.setApiOrg(orgId);
  const patch: Record<string, unknown> = { currentOrgId: orgId, currentProjectId: null };
  const drop = { predicate: (q: { queryKey: QueryKey }) => !keepAcrossOrgs(q.queryKey) };
  void deps.qc.cancelQueries(drop);
  deps.qc.removeQueries(drop);
  deps.qc.setQueryData<Me | null>(coreKeys.me, (prev) => (prev ? { ...prev, settings: { ...prev.settings, ...patch } as UserSettings } : prev));
  await deps.updateSettings(patch);
}
