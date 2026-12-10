import type { DeviceWorkspaceService } from '@hive/contracts';
import type { RunnersRuntime } from './runtime.ts';

export function createDeviceWorkspace({ repo, hub, watchWorkspace }: RunnersRuntime): DeviceWorkspaceService {
  return {
    device: (id) => repo.get(id),
    ownDevices: (orgId, userId) => repo.ownIn(orgId, userId),
    ownedBy: (userId) => repo.ownedBy(userId),
    ofOrg: (orgId) => repo.ofOrg(orgId),
    watch: watchWorkspace,
    isOnline: (deviceId) => hub.isOnline(deviceId),
    supportsLiveSessions: (deviceId) => hub.supportsLiveSessions(deviceId),
    supportsOrca: (deviceId) => hub.supportsOrca(deviceId),
    supportsOrcaLive: (deviceId) => hub.supportsOrcaLive(deviceId),
    supportsOrcaHandoff: (deviceId) => hub.supportsOrcaHandoff(deviceId),
    supportsRex: (deviceId) => hub.supportsRex(deviceId),
    localSessions: (deviceId, source) => hub.localSessions(deviceId, source),
    readLocal: (deviceId, sessionId, lines) => hub.readLocal(deviceId, sessionId, lines),
    sendSettings: (deviceId, integrations) => hub.sendSettings(deviceId, integrations),
    openLive: (deviceId, attachId, req, onEvent) => hub.openLive(deviceId, attachId, req, onEvent),
    sendLive: (attachId, msg) => hub.sendLive(attachId, msg),
    closeLive: (attachId) => hub.closeLive(attachId),
    orcaHandoff: (deviceId, ask, timeoutMs) => hub.orcaHandoff(deviceId, ask, timeoutMs),
  };
}
