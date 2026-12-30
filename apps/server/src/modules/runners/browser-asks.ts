import type { BrowserCheckOutcome, BrowserCheckRequest, BrowserViewport, DeviceBrowserResult, DeviceRecording, DeviceScreenshot, Id, RunnerClientMessage } from '@hive/contracts';
import { BROWSER_CHECK_LIMITS, BROWSER_VIEWPORTS } from '@hive/contracts';

const MAX_SCREENSHOTS = BROWSER_VIEWPORTS.length * BROWSER_CHECK_LIMITS.screenshotsPerView;

interface Film {
  parts: Buffer[];
  bytes: number;
}

interface PendingCheck {
  deviceId: Id;
  screenshots: DeviceScreenshot[];
  films: Map<BrowserViewport, Film> | null;
  settle: (outcome: BrowserCheckOutcome) => void;
}

function addPart(films: Map<BrowserViewport, Film>, part: { viewport: BrowserViewport; dataBase64: string }): void {
  const film = films.get(part.viewport) ?? { parts: [], bytes: 0 };
  films.set(part.viewport, film);
  const data = Buffer.from(part.dataBase64, 'base64');
  film.bytes += data.length;
  if (film.bytes <= BROWSER_CHECK_LIMITS.recordingBytes) film.parts.push(data);
}

function recordingsOf(result: DeviceBrowserResult, films: ReadonlyMap<BrowserViewport, Film> | null): DeviceRecording[] {
  return result.views.flatMap(({ viewport, recording }) => {
    const video = Buffer.concat(films?.get(viewport)?.parts ?? []);
    if (!recording || video.length === 0 || video.length !== recording.bytes) return [];
    const { width, height, durationMs, cut } = recording;
    return [{ viewport, width, height, durationMs, cut, video }];
  });
}

export class BrowserAsks {
  readonly #pending = new Map<string, PendingCheck>();
  #asked = 0;

  ask(deviceId: Id, { record }: BrowserCheckRequest, send: (requestId: string) => boolean): Promise<BrowserCheckOutcome> {
    const requestId = `bc_${++this.#asked}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({ ok: false, reason: 'timed_out', detail: 'The device did not answer' }), BROWSER_CHECK_LIMITS.timeoutMs);
      timer.unref();
      const settle = (outcome: BrowserCheckOutcome) => {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        resolve(outcome);
      };
      this.#pending.set(requestId, { deviceId, screenshots: [], films: record ? new Map() : null, settle });
      if (!send(requestId)) settle({ ok: false, reason: 'offline', detail: 'The device is offline' });
    });
  }

  onMessage(deviceId: Id, msg: Extract<RunnerClientMessage, { t: 'browser.screenshot' | 'browser.recording' | 'browser.result' }>): void {
    const pending = this.#pending.get(msg.requestId);
    if (!pending || pending.deviceId !== deviceId) return;
    if (msg.t === 'browser.screenshot') {
      if (pending.screenshots.length < MAX_SCREENSHOTS) pending.screenshots.push(msg.screenshot);
    } else if (msg.t === 'browser.recording') {
      if (pending.films) addPart(pending.films, msg.part);
    } else if (msg.result) pending.settle({ ok: true, result: msg.result, screenshots: pending.screenshots, recordings: recordingsOf(msg.result, pending.films) });
    else pending.settle({ ok: false, reason: msg.error?.code ?? 'could_not_start', detail: msg.error?.message ?? 'The device returned no answer' });
  }

  dropDevice(deviceId: Id | null, detail: string): void {
    for (const pending of [...this.#pending.values()]) if (deviceId === null || pending.deviceId === deviceId) pending.settle({ ok: false, reason: 'offline', detail });
  }
}
