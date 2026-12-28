import type { BrowserCheckOutcome, DeviceScreenshot, Id, RunnerClientMessage } from '@hive/contracts';
import { BROWSER_CHECK_LIMITS, BROWSER_VIEWPORTS } from '@hive/contracts';

const MAX_SCREENSHOTS = BROWSER_VIEWPORTS.length * BROWSER_CHECK_LIMITS.screenshotsPerView;

interface PendingCheck {
  deviceId: Id;
  screenshots: DeviceScreenshot[];
  settle: (outcome: BrowserCheckOutcome) => void;
}

export class BrowserAsks {
  readonly #pending = new Map<string, PendingCheck>();

  ask(deviceId: Id, requestId: string, send: () => boolean): Promise<BrowserCheckOutcome> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle({ ok: false, reason: 'timed_out', detail: 'The device did not answer' }), BROWSER_CHECK_LIMITS.timeoutMs);
      timer.unref();
      const settle = (outcome: BrowserCheckOutcome) => {
        clearTimeout(timer);
        this.#pending.delete(requestId);
        resolve(outcome);
      };
      this.#pending.set(requestId, { deviceId, screenshots: [], settle });
      if (!send()) settle({ ok: false, reason: 'offline', detail: 'The device is offline' });
    });
  }

  onMessage(deviceId: Id, msg: Extract<RunnerClientMessage, { t: 'browser.screenshot' | 'browser.result' }>): void {
    const pending = this.#pending.get(msg.requestId);
    if (!pending || pending.deviceId !== deviceId) return;
    if (msg.t === 'browser.screenshot') {
      if (pending.screenshots.length < MAX_SCREENSHOTS) pending.screenshots.push(msg.screenshot);
    } else if (msg.result) pending.settle({ ok: true, result: msg.result, screenshots: pending.screenshots });
    else pending.settle({ ok: false, reason: msg.error?.code ?? 'could_not_start', detail: msg.error?.message ?? 'The device returned no answer' });
  }

  dropDevice(deviceId: Id | null, detail: string): void {
    for (const pending of [...this.#pending.values()]) if (deviceId === null || pending.deviceId === deviceId) pending.settle({ ok: false, reason: 'offline', detail });
  }
}
