import type { Id, RunProvenance } from '@hive/contracts';
import { makeProvenance, provenanceHasOwnerAuthority } from '@hive/contracts';
import type { RunTriggerKind } from './types.ts';

export function automationRunProvenance(
  automation: { id: Id; ownerId: Id },
  opts: { triggerKind: RunTriggerKind; triggerEvent: string | null; source?: string | null; actingUserId?: Id },
): RunProvenance {
  switch (opts.triggerKind) {
    case 'manual':
      return makeProvenance('user', { ...(opts.actingUserId ? { actorId: opts.actingUserId } : {}), ownerId: automation.ownerId, sourceId: automation.id });
    case 'schedule':
      return makeProvenance('schedule', { sourceId: automation.id });
    case 'webhook':
    case 'poll': {
      const what = [opts.source, opts.triggerEvent].filter(Boolean).join(':');
      return makeProvenance('webhook', { sourceId: (what || automation.id).slice(0, 300) });
    }
    case 'event':
      return makeProvenance('event', { sourceId: (opts.triggerEvent ?? automation.id).slice(0, 300) });
  }
}

export function actionProvenance(automationId: Id, run: { provenance?: RunProvenance | null }): RunProvenance {
  const base = run.provenance ?? makeProvenance('schedule');
  return { kind: base.kind, ...(base.actorId ? { actorId: base.actorId } : {}), sourceId: `automation:${automationId}`, onBehalfOfOwner: provenanceHasOwnerAuthority(run.provenance) };
}
