import { roleAtLeast, type Id } from '@hive/contracts';
import { conflict, forbidden, notFound, sm, type ModuleContext } from '../../sdk.ts';
import { isRunPrincipal } from './routes/context.ts';
import * as store from './store.ts';
import type { RunRow, StepRow } from './types.ts';

function waitsForAnotherExecutor(run: RunRow, step: StepRow | undefined): boolean {
  if (step?.status === 'blocked') return Boolean(step.meta['payerBlocked'] || step.meta['runnerHold']);
  return step?.status === 'failed' && (run.status === 'failed' || run.status === 'cancelled');
}

export async function handoffableStepRun(ctx: ModuleContext, input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<RunRow> {
  const run = await store.getRunRow(ctx.db, input.runId);
  if (!run) throw notFound(sm('runNotFound'));
  const role = await ctx.identity.getOrgRole(input.actingUserId, run.orgId);
  if (!role) throw notFound(sm('runNotFound'));
  if (!isRunPrincipal(run, input.actingUserId) && !roleAtLeast(role, 'admin')) throw forbidden(sm('onlyStarterOrAdminHandsOff'));
  const step = (await store.latestSteps(ctx.db, run.id)).find((st) => st.nodeId === input.nodeId);
  if (!waitsForAnotherExecutor(run, step)) throw conflict(sm('stepNotWaitingForHandoff'));
  return run;
}
