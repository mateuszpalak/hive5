import type { Device } from '../devices.ts';
import type { Id } from '../primitives.ts';
import type { DeviceIntegrationSettings, ExternalWorkspaceSource, LocalLiveMode, LocalSession } from '../local-sessions.ts';
import type { RunnerServerMessage } from '../runner-protocol.ts';

export type StoredDevice = Omit<Device, 'online'>;

export interface DeviceLocalState {
  available: boolean;
  error: string | null;
  sessions: LocalSession[];
  updatedAt: string;
  version: string | null;
}

export type DeviceLiveEvent =
  { t: 'output'; seq: number; dataBase64: string } | { t: 'resized'; cols: number; rows: number } | { t: 'rejected'; error: string; reason: string | null } | { t: 'detached'; reason: string };

export interface DeviceLiveOpened {
  flavor: 'core' | 'legacy';
  cols: number | null;
  rows: number | null;
  resizable: boolean;
}

export interface DeviceLiveRequest {
  sessionId: string;
  mode: LocalLiveMode;
  cols: number;
  rows: number;
  keepSize?: boolean;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type OrcaHandoffAsk = DistributiveOmit<Extract<RunnerServerMessage, { t: 'orca.handoff' }>, 't' | 'requestId'>;

export type DeviceWorkspaceSignal = 'hello' | 'changed';

export interface DeviceWorkspaceService {
  device(id: Id): Promise<StoredDevice | null>;
  ownDevices(orgId: Id, userId: Id): Promise<StoredDevice[]>;
  ownedBy(userId: Id): Promise<StoredDevice[]>;
  ofOrg(orgId: Id): Promise<StoredDevice[]>;
  watch(listener: (deviceId: Id, signal: DeviceWorkspaceSignal) => Promise<void> | void): () => void;
  isOnline(deviceId: Id): boolean;
  supportsLiveSessions(deviceId: Id): boolean;
  supportsOrca(deviceId: Id): boolean;
  supportsOrcaLive(deviceId: Id): boolean;
  supportsOrcaHandoff(deviceId: Id): boolean;
  supportsRex(deviceId: Id): boolean;
  localSessions(deviceId: Id, source: ExternalWorkspaceSource): DeviceLocalState | null;
  readLocal(deviceId: Id, sessionId: string, lines?: number): Promise<string>;
  sendSettings(deviceId: Id, integrations: Required<DeviceIntegrationSettings>): boolean;
  openLive(deviceId: Id, attachId: string, req: DeviceLiveRequest, onEvent: (e: DeviceLiveEvent) => void): Promise<DeviceLiveOpened>;
  sendLive(attachId: string, msg: { t: 'local.input'; data: string } | { t: 'local.resize'; cols: number; rows: number }): boolean;
  closeLive(attachId: string): void;
  orcaHandoff(deviceId: Id, ask: OrcaHandoffAsk, timeoutMs: number): Promise<unknown>;
}
