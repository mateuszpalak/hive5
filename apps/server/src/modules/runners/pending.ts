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
import { DeviceRequestError } from '../../sdk.ts';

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

export function settlePending<T>(map: Map<string, PendingAnswer<T>>, { deviceId }: { deviceId: Id }, requestId: string, error: string | undefined, value: T | undefined, fallback: string): void {
  const pending = map.get(requestId);
  if (!pending || pending.deviceId !== deviceId) return;
  map.delete(requestId);
  clearTimeout(pending.timer);
  if (error !== undefined || value === undefined) pending.reject(new DeviceRequestError(error ?? fallback));
  else pending.resolve(value);
}

export function dropPending(asks: Map<string, PendingRequest>[], deviceId: Id): void {
  for (const map of asks) {
    for (const [id, pending] of [...map]) {
      if (pending.deviceId !== deviceId) continue;
      map.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new DeviceRequestError('The device disconnected'));
    }
  }
}
