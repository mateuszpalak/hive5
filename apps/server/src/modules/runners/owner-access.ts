import type { Id } from '@hive/contracts';
import type { RunnersRuntime } from './runtime.ts';

export const OWNER_CHECK_INTERVAL_MS = 60_000;

export async function revokeDevicesOfRemovedMember(rt: RunnersRuntime, orgId: Id, userId: Id): Promise<void> {
  if (await rt.ctx.identity.getOrgRole(userId, orgId)) return;
  for (const id of await rt.repo.revokeOwnedIn(orgId, userId)) {
    rt.hub.disconnect(id);
    await rt.ctx.audit({ orgId, actor: { kind: 'system' }, action: 'runner.device.revoked', target: id, data: { reason: 'member_removed', ownerId: userId } });
    await rt.announce(id);
  }
}

export async function disconnectDevicesWithoutActiveOwner({ repo, hub }: RunnersRuntime): Promise<void> {
  const online = hub.onlineIds();
  const active = await repo.withActiveOwner(online);
  for (const id of online) if (!active.has(id)) hub.disconnect(id);
}

export function watchDeviceOwners(rt: RunnersRuntime): void {
  const { ctx } = rt;
  ctx.bus.on('org.member.removed', ({ orgId, userId }) => revokeDevicesOfRemovedMember(rt, orgId, userId));
  const timer = setInterval(() => void disconnectDevicesWithoutActiveOwner(rt).catch((err) => ctx.log.warn({ err }, 'device owner check failed')), OWNER_CHECK_INTERVAL_MS);
  timer.unref();
  ctx.onClose(async () => clearInterval(timer));
}
