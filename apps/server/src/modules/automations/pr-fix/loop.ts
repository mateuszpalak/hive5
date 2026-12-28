import type { HiveEventMap, Id, JsonObject } from '@hive/contracts';
import { createKeyedLock, forbidden, isModuleOn, notFound, sm, type Db, type ModuleContext } from '../../../sdk.ts';
import { createAttempts } from './attempts.ts';
import { CHECKS_POLL_MS, createChecking } from './checking.ts';
import { pullEventOf } from './feedback.ts';
import { createInputs } from './inputs.ts';
import { createIntake } from './intake.ts';
import { createOutcomes } from './outcomes.ts';
import { createFixStore, type FixRow } from './store.ts';

export type PrFixLoop = ReturnType<typeof createPrFixLoop>;

export function createPrFixLoop(ctx: ModuleContext) {
  const store = createFixStore(ctx.db as Db);
  const outcomes = createOutcomes(ctx, store);
  const { end, stop } = outcomes;
  const inputs = createInputs(ctx, store, outcomes);
  const { handlesFeedback, onPullEvent } = createIntake(ctx, store, outcomes, inputs);
  const { start, settle } = createAttempts(ctx, store, outcomes, inputs);
  const lookAtChecks = createChecking(ctx, store, outcomes, inputs);
  const locks = createKeyedLock();
  const locked = <T>(at: { orgId: Id; subject: string }, work: () => Promise<T>): Promise<T> => locks.run(`${at.orgId}:${at.subject}`, work);

  async function wake(id: Id): Promise<void> {
    const seen = await store.get(id);
    if (!seen) return;
    await locked(seen, async () => {
      const fix = await store.get(id);
      if (!fix) return;
      if (!(await isModuleOn(ctx, fix.orgId, 'automations'))) return void (await store.wakeIn(id, CHECKS_POLL_MS, { counts: false }));
      if (fix.state === 'waiting') await start(fix);
      else if (fix.state === 'fixing') await settle(fix);
      else if (fix.state === 'checking') await lookAtChecks(fix);
    });
  }

  return {
    store,
    wake,

    async handles(orgId: Id, event: string, payload: JsonObject): Promise<boolean> {
      const parsed = pullEventOf(event, payload);
      if (!parsed) return false;
      return handlesFeedback(orgId, parsed).catch((err: unknown) => {
        ctx.log.warn({ err, event }, 'pull request fix: could not tell whose pull request it is');
        return false;
      });
    },

    async onIntegrationEvent({ orgId, app, event, payload }: HiveEventMap['integration.event']): Promise<void> {
      const parsed = app === 'github' ? pullEventOf(event, payload) : null;
      if (!parsed || !(await isModuleOn(ctx, orgId, 'automations'))) return;
      await locked({ orgId, subject: parsed.pull.subject }, () => onPullEvent(orgId, parsed));
    },

    async onRunFinished(runId: Id): Promise<void> {
      const fix = await store.byRun(runId);
      if (fix) await wake(fix.id);
    },

    async sweep(now: Date = new Date()): Promise<void> {
      for (const id of await store.due(now)) await wake(id).catch((err: unknown) => ctx.log.warn({ err, fixId: id }, 'pull request fix failed'));
    },

    async close(orgId: Id, id: Id, by: { userId: Id; isAdmin: boolean }, said: string | null): Promise<FixRow> {
      const seen = await store.get(id);
      if (!seen || seen.orgId !== orgId) throw notFound(sm('prFix.notFound'));
      if (seen.payerId !== by.userId && !by.isAdmin) throw forbidden(sm('prFix.closeRefused'));
      return locked(seen, async () => {
        const fix = (await store.get(id))!;
        if (await end(fix, { state: 'closed', reason: 'closed_by_person', feedback: 'dismissed', said })) {
          await ctx.audit({ orgId, actor: { kind: 'user', id: by.userId }, action: 'automations.pr_fix.closed', target: id, data: { repo: fix.repo, number: fix.prNumber } });
        }
        return (await store.get(id))!;
      });
    },

    async setSwitch(input: { orgId: Id; projectId: Id; userId: Id; on: boolean; maxAttempts: number }): Promise<void> {
      if (input.on) await store.switchOn(input);
      else {
        for (const id of await store.switchOff(input.projectId, input.userId)) {
          const seen = await store.get(id);
          if (seen) await locked(seen, async () => stop((await store.get(id))!, 'switched_off'));
        }
      }
      await ctx.audit({
        orgId: input.orgId,
        actor: { kind: 'user', id: input.userId },
        action: input.on ? 'automations.pr_fix.switched_on' : 'automations.pr_fix.switched_off',
        target: input.projectId,
        data: { maxAttempts: input.maxAttempts },
      });
    },
  };
}
