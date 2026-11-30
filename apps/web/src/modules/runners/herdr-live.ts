/**
 * PLQ-470 (D38): working with herdr sessions from Hive5: the pure parts (links, keys, the input
 * queue, buffering early output, notices) and the HTTP calls of the live view. The view itself is
 * `HerdrLiveView.tsx`; the page `HerdrLivePage.tsx`.
 */
import {
  PREVIEW_FEATURE_IDS,
  type DeviceLocalSessions,
  type LocalLiveAttachRequest,
  type LocalLiveAttachResponse,
  type LocalLiveEndReason,
  type LocalSession,
  type LocalSessionsResponse,
} from '@hive/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, lazyRecord, useFeature, useSession, useWsEvent, type IslandNotice } from '@/shell';
import { herdrMessages } from './herdr.messages';

const { t } = herdrMessages;

/** the in-app path of a live herdr view (also the Notice Island link) */
export function herdrLiveLink(deviceId: string, sessionId: string): string {
  return `/herdr/${deviceId}/${encodeURIComponent(sessionId)}`;
}

/** same query key as the dashboard's "In herdr" list, so both share one cache entry */
export const localSessionsKey = (orgId: string) => ['runners', 'local-sessions', orgId] as const;

/**
 * herdr sessions of the user's own devices (only devices with "Show sessions from herdr" on).
 * Nothing is asked for, and nothing is returned, while the experimental herdr feature is off (D46).
 */
export function useLocalSessions(opts: { enabled?: boolean } = {}) {
  const { org } = useSession();
  const herdr = useFeature(PREVIEW_FEATURE_IDS.herdr);
  const qc = useQueryClient();
  useWsEvent('runner.local_sessions.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  const query = useQuery({
    queryKey: localSessionsKey(org.id),
    queryFn: async () => (await api.get<LocalSessionsResponse>('/api/runners/local-sessions')).devices,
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

/** the name a herdr session goes by in Hive5 */
export function sessionName(s: Pick<LocalSession, 'title' | 'agent'>): string {
  return s.title ?? s.agent ?? t('session');
}

const SESSION_STATUSES = ['working', 'blocked', 'done', 'idle', 'unknown'] as const satisfies readonly LocalSession['status'][];
export const STATUS_WORD: Readonly<Record<LocalSession['status'], string>> = lazyRecord(SESSION_STATUSES, (s) => t(`status.${s}`));

/** the state chip of a herdr session: amber only when it waits for a person (D15) */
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

// ---- Notice Island: "herdr: <agent> is waiting" ----------------------------------------------------

export const herdrNoticeKey = (deviceId: string, sessionId: string) => `herdr:${deviceId}:${sessionId}`;

/** a sticky notice for every herdr agent that waits for the person (it answers in the live view) */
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

// ---- keys and input -------------------------------------------------------------------------

export type QuickKey = 'enter' | 'esc' | 'ctrl-c' | 'up' | 'down' | 'tab';

/** bytes of a quick key; arrows follow the program's cursor-key mode (DECCKM) */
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

/** one input request carries at most this much (the server's limit) */
export const MAX_INPUT_CHARS = 4096;

/**
 * Typing → POSTs in order, one at a time: what arrives while one is in flight is sent together
 * with the next one (a fast typist makes few requests, nothing is reordered).
 */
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
          this.#onError(err as Error);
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

/**
 * Output that arrives before the attach request answered (the device starts streaming at once):
 * kept briefly per attach id, then replayed into the view that turns out to own it.
 */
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

/** the sentence for the end of a live view (active language) */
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

// ---- HTTP ------------------------------------------------------------------------------------

const base = (deviceId: string) => `/api/runners/local-sessions/${deviceId}/live`;

export const herdrLiveApi = {
  open: (deviceId: string, body: LocalLiveAttachRequest) => api.post<LocalLiveAttachResponse>(base(deviceId), body),
  input: (deviceId: string, attachId: string, data: string) => api.post<{ ok: true }>(`${base(deviceId)}/${attachId}/input`, { data }),
  resize: (deviceId: string, attachId: string, cols: number, rows: number) => api.post<{ ok: true }>(`${base(deviceId)}/${attachId}/resize`, { cols, rows }),
  keepalive: (deviceId: string, attachId: string) => api.post<{ ok: true }>(`${base(deviceId)}/${attachId}/keepalive`, {}),
  /** `unloading`: the tab is closing; the request must outlive the page */
  close: (deviceId: string, attachId: string, unloading = false) => api.delete<{ ok: true }>(`${base(deviceId)}/${attachId}`, unloading ? { keepalive: true } : {}),
};

// ---- size on phones (D38) ---------------------------------------------------------------------

/** a phone or a narrow window: the pane is not resized to the view unless the person opts in */
export const PHONE_QUERY = '(pointer: coarse), (max-width: 767px)';

/** "Fit the terminal to the screen": remembered on this device (default off) */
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
  } catch {
    /* private mode: not remembered */
  }
}

export interface LiveSizing {
  /** ask the device to keep the pane's size when taking control */
  keepSize: boolean;
  /** scale the font so the pane's full width fits the screen (no horizontal scroll) */
  fitWidth: boolean;
}

/**
 * Desktop: taking control sizes the pane to the view (it gets its own size back afterwards).
 * Phone: the pane keeps its size and the view scales to fit, unless "Fit the terminal to the screen".
 */
export function liveSizing(phone: boolean, resizeOnPhone: boolean): LiveSizing {
  return phone && !resizeOnPhone ? { keepSize: true, fitWidth: true } : { keepSize: false, fitWidth: false };
}

/** the font size (px) at which `cols` monospace cells fill `widthPx` (a cell is about 0.6 em) */
export function fitFontSize(widthPx: number, cols: number, base = 13, min = 4): number {
  if (!(widthPx > 0) || !(cols > 0)) return base;
  const size = Math.floor((widthPx / (cols * 0.6)) * 10) / 10;
  return Math.min(base, Math.max(min, size));
}
