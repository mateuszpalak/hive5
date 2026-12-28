import type { ServerMessageCatalog } from './server-messages.ts';

export const SERVER_MESSAGES_DEVICES_EN = {
  deviceNotFound: 'Device not found',
  environmentPersonOnly: "Commands that run on people's devices are set and allowed by a person in the Hive5 app; an API token (script, MCP, agent) cannot do it",
  environmentChanged: 'The commands changed in the meantime. Read the new ones before you allow them',
  deviceSettingsChangedOwner: 'The device settings are changed by its owner',
  onlyDeviceOwnerSeesLocalSessions: 'Only the device owner sees local sessions',
  herdrIntegrationOff: 'The herdr integration is turned off. Turn it on in Settings → Experimental',
  showingHerdrSessionsTurnedOffDevice: 'Showing herdr sessions is turned off for this device',
  noSuchSessionMayEnded: 'No such session (it may have ended)',
  orcaIntegrationOff: 'The Orca integration is turned off. Turn it on in Settings → Experimental',
  showingOrcaSessionsTurnedOffDevice: 'Showing Orca sessions is turned off for this device',
  orcaLiveNotSupported: 'This device cannot show Orca terminals live yet; update the Hive5 app (until then: the read-only preview)',
  orcaHandoffOnlyOwnDevice: "Only the device's owner can hand a task over to Orca on it",
  orcaHandoffNotSupported: 'This device cannot hand tasks over to Orca yet; update the Hive5 app',
  orcaHandoffFailed: 'Orca could not take the task: {error}',
  orcaHandoffOnlyPerson: 'Only a person in the Hive5 app can hand a task over to Orca, not an API token',
  orcaHandoffNotFound: 'Orca handoff not found',
  rexIntegrationOff: 'The Rex integration is turned off. Turn it on in Settings → Experimental',
  showingRexSessionsTurnedOffDevice: 'Showing Rex sessions is turned off for this device',
} as const satisfies ServerMessageCatalog;
