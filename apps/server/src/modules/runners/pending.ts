import {
  RUNNER_JUDGE_ERROR_CODES,
  type DeviceLiveEvent,
  type DeviceLiveOpened,
  type DeviceProviderLoginErrorCode,
  type DeviceProviderLoginProvider,
  type Id,
  type RunnerJudgeAnswer,
  type RunnerJudgeErrorCode,
} from '@hive/contracts';

export interface LiveLink {
  deviceId: Id;
  onEvent: (e: DeviceLiveEvent) => void;
  pending: { resolve: (o: DeviceLiveOpened) => void; reject: (err: Error) => void; timer: NodeJS.Timeout } | null;
}

export interface PendingAnswer<T> {
  deviceId: Id;
  resolve: (value: T) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

export type PendingRead = PendingAnswer<string>;

export type PendingRequest = Pick<PendingAnswer<unknown>, 'deviceId' | 'reject' | 'timer'>;

export type PendingHandoff = PendingAnswer<unknown>;

export interface PendingJudge {
  deviceId: Id;
  resolve: (answer: RunnerJudgeAnswer) => void;
  timer: NodeJS.Timeout;
  cleanup: () => void;
}

export type DeviceLoginStep = { ok: true; url?: string; expiresAt?: string } | { ok: false; code: DeviceProviderLoginErrorCode; error: string };

export interface DeviceLogin {
  deviceId: Id;
  loginId: string;
  userId: Id;
  provider: DeviceProviderLoginProvider;
  state: 'starting' | 'waiting' | 'completing';
  waiter: ((step: DeviceLoginStep) => void) | null;
  expiry: NodeJS.Timeout;
}

export function judgeCode(code: string | undefined): Extract<RunnerJudgeAnswer, { ok: false }>['code'] {
  return (RUNNER_JUDGE_ERROR_CODES as readonly string[]).includes(code ?? '') ? (code as RunnerJudgeErrorCode) : 'failed';
}
