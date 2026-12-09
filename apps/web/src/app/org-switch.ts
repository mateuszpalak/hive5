import type { QueryClient, QueryKey } from '@tanstack/react-query';
import type { Me, UserSettings } from '@hive/contracts';
import { coreKeys } from '@/lib/query';

/** /api/me stays: it carries the org list and the settings that name the new current org. */
function keepAcrossOrgs(key: QueryKey): boolean {
  return key.length === coreKeys.me.length && key.every((part, i) => part === coreKeys.me[i]);
}

export interface OrgSwitchDeps {
  qc: QueryClient;
  /** the org header of every following API call */
  setApiOrg(orgId: string): void;
  /** saves the settings on the server */
  updateSettings(patch: Record<string, unknown>): Promise<void>;
  /** leaves the current page (its channel or task belongs to the old org); resolves once there */
  goHome(): Promise<void>;
}

/**
 * PLQ-632: make `orgId` the current org (the last one used is remembered per person in
 * `UserSettings.currentOrgId`). First the page goes back to the start (a channel or task of the old
 * org would not exist in the new one), then everything cached for the old org is dropped (lists,
 * messages, counters: not every key names the org) and the cached /api/me names the new org at once.
 * `SessionProvider` keys the shell by the org, so the old org's components unmount: their realtime
 * topic subscriptions and event handlers go with them, and the new org's mount with the new header.
 */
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
