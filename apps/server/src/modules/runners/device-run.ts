import type { Id, RunnerServerMessage, RunnerSink } from '@hive/contracts';

export type DeviceRunSink = RunnerSink;

export interface DeviceRun {
  runId: Id;
  deviceId: Id;
  sink: DeviceRunSink;
  lastSeq: number;
  ackedSeq: number;
  unacked: number;
  ackTimer: NodeJS.Timeout | null;
  graceTimer: NodeJS.Timeout | null;
  queue: RunnerServerMessage[];
  approvals: Set<string>;
  cancelled: boolean;
}
