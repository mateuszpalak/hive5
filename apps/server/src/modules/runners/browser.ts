import type { BrowserCheckOutcome, BrowserCheckRequest, BrowserReason, EnvironmentState, Id } from '@hive/contracts';
import { runEnvironment } from './environments.ts';
import type { RunnersRuntime } from './runtime.ts';

const STARTING: readonly EnvironmentState[] = ['waiting_approval', 'setup', 'starting'];

const refused = (reason: BrowserReason, detail: string): BrowserCheckOutcome => ({ ok: false, reason, detail });

export async function offersBrowser({ environments }: RunnersRuntime, runId: Id): Promise<boolean> {
  return (await environments.consentOfRun(runId))?.browser ?? false;
}

export async function checkInBrowser(rt: RunnersRuntime, runId: Id, request: BrowserCheckRequest): Promise<BrowserCheckOutcome> {
  const [allowed, environment] = await Promise.all([rt.environments.consentOfRun(runId), runEnvironment(rt, runId)]);
  if (!allowed?.browser || !environment) return refused('not_enabled', 'The project environment does not allow opening the application in a browser');
  if (!allowed.consented) return refused('needs_consent', 'The owner of the device has not allowed the commands and the browser of this project on it');
  if (allowed.changed) return refused('environment_changed', 'The project environment was changed after this run started; the next run uses the new one');
  if (STARTING.includes(environment.state)) return refused('environment_starting', `The application is not ready yet (${environment.state})`);
  if (environment.state !== 'ready') return refused('environment', `The application is not running (${[environment.state, environment.step, environment.reason].filter(Boolean).join(', ')})`);
  if (!rt.hub.isOnline(environment.deviceId)) return refused('offline', 'The device is offline');
  if (!rt.hub.supportsFeature(environment.deviceId, 'browser')) return refused('device_outdated', 'The device has an older Hive5 Core version without browser checks; update the Hive5 app');
  const { record, ...steps } = request;
  const records = record === true && rt.hub.supportsFeature(environment.deviceId, 'browser_recording');
  return rt.hub.asks.checkInBrowser(environment.deviceId, runId, records ? { ...steps, record } : steps);
}
