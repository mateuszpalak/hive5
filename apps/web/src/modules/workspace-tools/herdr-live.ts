import {
  localSessionsResponseSchema,
  localLiveAttachResponseSchema,
  okResponseSchema,
  PREVIEW_FEATURE_IDS,
  type DeviceLocalSessions,
  type LocalLiveAttachRequest,
  type LocalLiveEndReason,
  type LocalSession,
  toError,
} from '@hive/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, lazyRecord, useFeature, useSession, useWsEvent, type IslandNotice } from '@/shell';
import { herdrMessages } from './herdr.messages';

const { t } = herdrMessages;

export function herdrLiveLink(deviceId: string, sessionId: string): string {
  return `/herdr/${deviceId}/${encodeURIComponent(sessionId)}`;
}

export const localSessionsKey = (orgId: string) => ['runners', 'local-sessions', orgId] as const;

export function useLocalSessions(opts: { enabled?: boolean } = {}) {
  const { org } = useSession();
  const herdr = useFeature(PREVIEW_FEATURE_IDS.herdr);
  const qc = useQueryClient();
  useWsEvent('runner.local_sessions.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  const query = useQuery({
    queryKey: localSessionsKey(org.id),
    queryFn: async () => (await api.get('/api/runners/local-sessions', localSessionsResponseSchema)).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: herdr && (opts.enabled ?? true),
  });
  return { ...query, data: herdr ? query.data : undefined };
}

export function findLocalSession(devices: readonly DeviceLocalSessions[] | undefined, deviceId: string, sessionId: string): { device: DeviceLocalSessions; session: LocalSession | null } | null {
  const device = devices?.find((d) => d.deviceId === deviceId);
  if (!device) return null;
  return { device, session: device.sessions.find((s) => s.id === sessionId) ?? null };
}

export function sessionName(s: Pick<LocalSession, 'title' | 'agent'>): string {
  return s.title ?? s.agent ?? t('session');
}

const SESSION_STATUSES = ['working', 'blocked', 'done', 'idle', 'unknown'] as const satisfies readonly LocalSession['status'][];
export const STATUS_WORD: Readonly<Record<LocalSession['status'], string>> = lazyRecord(SESSION_STATUSES, (s) => t(`status.${s}`));

export function statusTone(s: LocalSession['status']): 'waiting' | 'info' | 'success' | 'neutral' {
  switch (s) {
    case 'blocked':
      return 'waiting';
    case 'working':
      return 'info';
    case 'done':
      return 'success';
    default:
      return 'neutral';
  }
}

export const herdrNoticeKey = (deviceId: string, sessionId: string) => `herdr:${deviceId}:${sessionId}`;

export function blockedNotices(devices: readonly DeviceLocalSessions[], now = new Date()): IslandNotice[] {
  const out: IslandNotice[] = [];
  for (const d of devices) {
    for (const s of d.sessions) {
      if (s.status !== 'blocked') continue;
      out.push({
        key: herdrNoticeKey(d.deviceId, s.id),
        kind: 'herdr',
        sticky: true,
        title: t('notice.waiting', { agent: s.agent ?? t('notice.agent') }),
        body: [s.title, d.deviceName].filter(Boolean).join(' · '),
        link: herdrLiveLink(d.deviceId, s.id),
        createdAt: now.toISOString(),
      });
    }
  }
  return out;
}

export type QuickKey = 'enter' | 'esc' | 'ctrl-c' | 'up' | 'down' | 'tab';

export function keySequence(key: QuickKey, applicationCursor: boolean): string {
  switch (key) {
    case 'enter':
      return '\r';
    case 'esc':
      return '\x1b';
    case 'ctrl-c':
      return '\x03';
    case 'tab':
      return '\t';
    case 'up':
      return applicationCursor ? '\x1bOA' : '\x1b[A';
    case 'down':
      return applicationCursor ? '\x1bOB' : '\x1b[B';
  }
}

export const MAX_INPUT_CHARS = 4096;

export class InputQueue {
  #pending = '';
  #busy = false;
  readonly #send: (data: string) => Promise<void>;
  readonly #onError: (err: Error) => void;

  constructor(send: (data: string) => Promise<void>, onError: (err: Error) => void) {
    this.#send = send;
    this.#onError = onError;
  }

  push(data: string): void {
    this.#pending += data;
    void this.#drain();
  }

  async #drain(): Promise<void> {
    if (this.#busy) return;
    this.#busy = true;
    try {
      while (this.#pending) {
        const chunk = this.#pending.slice(0, MAX_INPUT_CHARS);
        this.#pending = this.#pending.slice(chunk.length);
        try {
          await this.#send(chunk);
        } catch (err) {
          this.#pending = '';
          this.#onError(toError(err));
        }
      }
    } finally {
      this.#busy = false;
    }
  }

  clear(): void {
    this.#pending = '';
  }
}

export class EarlyOutput {
  readonly #byId = new Map<string, { at: number; chunks: string[]; size: number }>();
  readonly #maxBytes: number;
  readonly #ttlMs: number;

  constructor(maxBytes = 512 * 1024, ttlMs = 10_000) {
    this.#maxBytes = maxBytes;
    this.#ttlMs = ttlMs;
  }

  keep(attachId: string, dataBase64: string, now = Date.now()): void {
    for (const [id, e] of this.#byId) if (now - e.at > this.#ttlMs) this.#byId.delete(id);
    const e = this.#byId.get(attachId) ?? { at: now, chunks: [], size: 0 };
    if (e.size + dataBase64.length > this.#maxBytes) return;
    e.chunks.push(dataBase64);
    e.size += dataBase64.length;
    this.#byId.set(attachId, e);
  }

  take(attachId: string): string[] {
    const e = this.#byId.get(attachId);
    this.#byId.delete(attachId);
    return e?.chunks ?? [];
  }
}

export function endText(reason: LocalLiveEndReason): string {
  switch (reason) {
    case 'exited':
      return t('end.exited');
    case 'removed':
      return t('end.removed');
    case 'lost':
      return t('end.lost');
    case 'offline':
      return t('end.offline');
    case 'expired':
      return t('end.expired');
    case 'slow':
      return t('end.slow');
    case 'shutdown':
      return t('end.shutdown');
    default:
      return t('end.other', { reason });
  }
}

const base = (deviceId: string) => `/api/runners/local-sessions/${deviceId}/live`;

export const herdrLiveApi = {
  open: (deviceId: string, body: LocalLiveAttachRequest) => api.post(base(deviceId), body, localLiveAttachResponseSchema),
  input: (deviceId: string, attachId: string, data: string) => api.post(`${base(deviceId)}/${attachId}/input`, { data }, okResponseSchema),
  resize: (deviceId: string, attachId: string, cols: number, rows: number) => api.post(`${base(deviceId)}/${attachId}/resize`, { cols, rows }, okResponseSchema),
  keepalive: (deviceId: string, attachId: string) => api.post(`${base(deviceId)}/${attachId}/keepalive`, {}, okResponseSchema),
  close: (deviceId: string, attachId: string, unloading = false) => api.delete(`${base(deviceId)}/${attachId}`, okResponseSchema, unloading ? { keepalive: true } : {}),
};

export const PHONE_QUERY = '(pointer: coarse), (max-width: 767px)';

const RESIZE_ON_PHONE_KEY = 'hive.herdr.resizeOnPhone';

export function readResizeOnPhone(): boolean {
  try {
    return localStorage.getItem(RESIZE_ON_PHONE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeResizeOnPhone(on: boolean): void {
  try {
    if (on) localStorage.setItem(RESIZE_ON_PHONE_KEY, '1');
    else localStorage.removeItem(RESIZE_ON_PHONE_KEY);
  } catch {}
}

export interface LiveSizing {
  keepSize: boolean;
  fitWidth: boolean;
}

export function liveSizing(phone: boolean, resizeOnPhone: boolean): LiveSizing {
  return phone && !resizeOnPhone ? { keepSize: true, fitWidth: true } : { keepSize: false, fitWidth: false };
}

export function fitFontSize(widthPx: number, cols: number, base = 13, min = 4): number {
  if (!(widthPx > 0) || !(cols > 0)) return base;
  const size = Math.floor((widthPx / (cols * 0.6)) * 10) / 10;
  return Math.min(base, Math.max(min, size));
}
