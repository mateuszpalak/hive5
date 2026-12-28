import { RUN_SLOT_WAIT_MS, type AgentRunContext, type Id } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { queuedAhead } from '../repo.ts';
import { runQueue } from '../runner-choice.ts';
import type { LiveRun, RunIO } from '../runner.ts';

export const SLOT_QUEUED_NOTE = 'Queued: the device already runs as many runs at once as it allows. This run starts by itself when one of them ends, in the order the runs were started.';

export const SLOT_WAIT_EXPIRED =
  'The device stayed at its limit of runs at once for 24 hours, so this run did not start. Start it again, raise the limit in the Hive5 app on the device, or hand it off ("Hand off…").';

export function queuesAtLimit(context: AgentRunContext): boolean {
  return runQueue(context) === 'workflow' || (typeof context.taskId === 'string' && context.taskId.length > 0);
}

export async function mustQueue(ctx: Pick<ModuleContext, 'db' | 'services'>, runId: Id, deviceId: Id, context: AgentRunContext): Promise<boolean> {
  if (!queuesAtLimit(context)) return false;
  if (ctx.services.optional('runners')?.freeSlots(deviceId) === 0) return true;
  return (await queuedAhead(ctx.db, runId)) > 0;
}

async function markQueued(db: Queryable, runId: Id): Promise<boolean> {
  const until = new Date(Date.now() + RUN_SLOT_WAIT_MS);
  const [row] = await db<{ fresh: boolean }[]>`
    WITH prev AS (SELECT status = 'waiting_for_runner' AND runner_wait_reason IS NOT DISTINCT FROM 'busy' AS queued FROM agent_runs WHERE id = ${runId})
    UPDATE agent_runs SET runner_wait_reason = 'busy', runner_wait_until = CASE WHEN prev.queued THEN runner_wait_until ELSE ${until} END
    FROM prev WHERE id = ${runId}
    RETURNING NOT prev.queued AS fresh`;
  return row?.fresh ?? false;
}

export async function enterSlotQueue(db: Queryable, live: LiveRun, io: RunIO): Promise<void> {
  let fresh = false;
  if (live.status === 'waiting_for_runner') {
    fresh = await markQueued(db, live.runId);
    if (fresh) await io.setStatus('waiting_for_runner');
  } else
    await io.setStatus('waiting_for_runner', async (tx) => {
      fresh = await markQueued(tx, live.runId);
    });
  if (fresh) io.emit({ type: 'thinking', text: SLOT_QUEUED_NOTE });
}

export async function queuedRunIds(db: Queryable, runner: string): Promise<Id[]> {
  const rows = await db<{ id: Id }[]>`
    SELECT id FROM agent_runs WHERE runner = ${runner} AND status = 'waiting_for_runner' AND runner_wait_reason = 'busy'
    ORDER BY started_at, id LIMIT 200`;
  return rows.map((r) => r.id);
}

export async function queuedDevices(db: Queryable): Promise<Id[]> {
  const rows = await db<{ runner: string }[]>`
    SELECT DISTINCT runner FROM agent_runs WHERE status = 'waiting_for_runner' AND runner_wait_reason = 'busy' AND runner LIKE 'device:%'`;
  return rows.map((r) => r.runner.slice('device:'.length));
}

export class DeviceSerial {
  readonly #tails = new Map<Id, Promise<void>>();

  run<T>(deviceId: Id, fn: () => Promise<T>): Promise<T> {
    const result = (this.#tails.get(deviceId) ?? Promise.resolve()).then(fn);
    const tail = result.then(
      () => undefined,
      () => undefined,
    );
    this.#tails.set(deviceId, tail);
    void tail.then(() => {
      if (this.#tails.get(deviceId) === tail) this.#tails.delete(deviceId);
    });
    return result;
  }
}
