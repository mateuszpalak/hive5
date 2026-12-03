import type { Id, RunProvenance } from '@hive/contracts';
import { makeProvenance, provenanceHasOwnerAuthority } from '@hive/contracts';
import type { RunTriggerKind } from './types.ts';

/**
 * Run provenance of an automation run (PLAN §15.1 p.3b).
 *
 * | trigger            | kind       | acts with the owner's authority                  |
 * |--------------------|------------|--------------------------------------------------|
 * | manual ("Run")   | `user`     | only when the owner runs it (an admin: no)       |
 * | schedule           | `schedule` | yes: the owner's own trusted trigger             |
 * | webhook / poll     | `webhook`  | no: data and timing come from a third party      |
 * | internal event     | `event`    | no: anyone in the org may cause the event        |
 *
 * THE RULE: a run without the owner's authority still uses the owner's account to execute, but
 * its agent steps get `context.provenance.onBehalfOfOwner = false` (the agents module then gives
 * them the least-privileged identity: no owner-private knowledge or memories, no auto-approved
 * tools). PLQ-574 (D60): automatic starts (schedule, webhook, poll, event, or no owner authority)
 * run on the owner's device chosen in "Where to run", only with a working sandbox and the network
 * restriction, never on the server. Workflows started by such a run inherit the provenance (and
 * with it the restriction).
 */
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

/** Provenance handed to an agent run / workflow run started by an automation action. */
export function actionProvenance(automationId: Id, run: { provenance?: RunProvenance | null }): RunProvenance {
  const base = run.provenance ?? makeProvenance('schedule');
  return { kind: base.kind, ...(base.actorId ? { actorId: base.actorId } : {}), sourceId: `automation:${automationId}`, onBehalfOfOwner: provenanceHasOwnerAuthority(run.provenance) };
}
