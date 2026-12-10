import { describeRunnerHold, isUnattendedProvenance, runnerHoldSchema, toJsonObject, unattendedRunnerOf, type Id, type JsonObject, type RunnerHold } from '@hive/contracts';
import { z } from 'zod';
import type { ModuleContext } from '../../../sdk.ts';
import { agentServerMode, renderServerMessage, sm } from '../../../sdk.ts';
import * as store from '../store.ts';
import type { RunRow, StepOutcome, StepRow } from '../types.ts';
import type { ExecContext } from './context.ts';

const jsonObject = z.record(z.string(), z.json());

export const runnerHoldJson = z.codec(jsonObject, runnerHoldSchema, {
  decode: (json, payload) => {
    const parsed = runnerHoldSchema.safeParse(json);
    if (parsed.success) return parsed.data;
    payload.issues.push({ code: 'custom', message: 'Not a runner hold', input: json });
    return z.NEVER;
  },
  encode: (hold) => toJsonObject(hold),
});

export function encodeRunnerHold(hold: RunnerHold): JsonObject {
  const encoded = runnerHoldJson.safeEncode(hold);
  return encoded.success ? encoded.data : toJsonObject(hold);
}

export function decodeRunnerHold(raw: unknown): RunnerHold | null {
  const json = jsonObject.safeParse(raw);
  if (!json.success) return null;
  const decoded = runnerHoldJson.safeDecode(json.data);
  return decoded.success ? decoded.data : null;
}

export function isUnattendedRun(run: Pick<RunRow, 'provenance' | 'startedByKind'>): boolean {
  return isUnattendedProvenance(run.provenance) || run.startedByKind === 'system';
}

export async function stepRunner(
  ec: Pick<ExecContext, 'ctx' | 'run' | 'step' | 'input'>,
  handedOff: { runnerTarget?: string } | null,
): Promise<{ ok: true; runnerTarget: string; unattended: boolean } | { ok: false; hold: RunnerHold }> {
  if (handedOff) return { ok: true, runnerTarget: handedOff.runnerTarget ?? '', unattended: false };
  if (!isUnattendedRun(ec.run)) return { ok: true, runnerTarget: '', unattended: false };
  const payerId = ec.run.actingUserId;
  if (!payerId) return { ok: false, hold: { state: 'blocked', reason: 'no_device' } };
  const def = await store.getDefinition(ec.ctx.db, ec.run.workflowId);
  const runners = ec.ctx.services.optional('runners');
  const devices = runners?.runRunnerDevices ? await runners.runRunnerDevices(payerId, ec.run.orgId) : null;
  const preferredDeviceId = runners?.preferredDeviceOf ? await runners.preferredDeviceOf(payerId, ec.run.orgId) : null;
  const placed = unattendedRunnerOf({ payerUserId: payerId, runWhere: def?.runWhere ?? null, devices, preferredDeviceId, serverMode: agentServerMode(ec.ctx.config) });
  if (placed.kind === 'run') return { ok: true, runnerTarget: placed.runnerTarget, unattended: true };
  const hold = placed.hold;
  if (hold.state !== 'waiting') return { ok: false, hold };
  const first = typeof ec.step.meta['runnerDeadline'] === 'string' ? ec.step.meta['runnerDeadline'] : null;
  const coalesced = typeof ec.step.meta['runnerCoalesced'] === 'number' ? ec.step.meta['runnerCoalesced'] : 0;
  if (first && new Date(first).getTime() <= Date.now()) return { ok: false, hold: { state: 'blocked', reason: 'timeout', deviceId: hold.deviceId } };
  return { ok: false, hold: { ...hold, ...(first ? { deadline: new Date(first).toISOString() } : {}), ...(coalesced ? { coalesced } : {}) } };
}

export async function parkForRunner(ec: Pick<ExecContext, 'ctx' | 'run' | 'node' | 'workflowName' | 'log'>, hold: RunnerHold): Promise<StepOutcome> {
  const payerId = ec.run.actingUserId;
  ec.log(describeRunnerHold(hold));
  if (hold.state === 'blocked' && payerId) await notifyRunnerBlocked(ec.ctx, { runId: ec.run.id, payerId, title: `${ec.workflowName}: ${ec.node.label || ec.node.id}`, hold });
  const info: JsonObject = { runnerHold: encodeRunnerHold(hold), ...(payerId ? { payerId } : {}) };
  return { status: 'blocked', output: info, meta: info };
}

export async function notifyRunnerBlocked(ctx: ModuleContext, input: { runId: Id; payerId: Id; title: string; hold: RunnerHold }): Promise<void> {
  if (input.hold.state !== 'blocked') return;
  try {
    const locale = await ctx.identity.localeOf(input.payerId);
    await ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          kind: 'approval',
          title: renderServerMessage(locale, sm('notify.workflowNoRunner', { title: input.title.slice(0, 200) })),
          body: renderServerMessage(locale, sm(`runnerHold.${input.hold.reason}`)),
          link: `/workflows/runs/${input.runId}`,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [input.payerId] } },
    );
  } catch (err) {
    ctx.log.warn({ err, runId: input.runId }, 'runner hold notification failed');
  }
}

export function stepRunnerHold(step: Pick<StepRow, 'meta'>): RunnerHold | null {
  return decodeRunnerHold(step.meta['runnerHold']);
}
