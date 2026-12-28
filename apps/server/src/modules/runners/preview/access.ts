import type { Id, PreviewRefusal, RunEnvironment } from '@hive/contracts';
import { runEnvironment } from '../environments.ts';
import type { RunnersRuntime } from '../runtime.ts';

export interface PreviewStanding {
  environment: RunEnvironment | null;
  ownerId: Id | null;
  refusal: PreviewRefusal | null;
}

export type PreviewSource = Pick<RunnersRuntime, 'ctx' | 'environments' | 'hub'>;

export async function previewStanding(rt: PreviewSource, runId: Id): Promise<PreviewStanding> {
  const [consent, environment] = await Promise.all([rt.environments.consentOfRun(runId), runEnvironment(rt, runId)]);
  const standing = (refusal: PreviewRefusal | null): PreviewStanding => ({ environment, ownerId: consent?.ownerId ?? null, refusal });
  if (environment?.state !== 'ready') return standing('no_application');
  if (!consent?.consented) return standing('needs_consent');
  if (consent.changed) return standing('environment_changed');
  if (!rt.hub.isOnline(environment.deviceId)) return standing('offline');
  return standing(rt.hub.supportsFeature(environment.deviceId, 'preview') ? null : 'device_outdated');
}

export async function mayVisit({ ctx }: PreviewSource, person: { userId: Id; sessionId: Id }, runId: Id): Promise<boolean> {
  const [active, readable] = await Promise.all([ctx.auth.isSessionActive(person.sessionId), ctx.services.agents.canReadRun(person.userId, runId)]);
  return active && readable;
}
