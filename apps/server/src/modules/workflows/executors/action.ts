import type { Id, JsonObject } from '@hive/contracts';
import type { AppContext, AppPlugin } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../../sdk.ts';
import { repeatedEffect } from '../revision.ts';
import type { ActionCheckResult, RunRow } from '../types.ts';
import { BUILTIN_ACTIONS } from './builtin-actions.ts';
import type { ExecContext, Executor } from './context.ts';
import { artifactSpec } from './output.ts';
import { num, s, sleep } from './util.ts';
import { errorMessage } from '@hive/contracts';

async function runAppAction(ec: ExecContext, action: string, params: JsonObject): Promise<JsonObject> {
  const marketplace = ec.ctx.services.optional('marketplace');
  if (!marketplace) throw new Error('The Marketplace is unavailable; the app action cannot be run');
  return marketplace.runAppAction({ orgId: ec.run.orgId, action, input: { ...params, idempotencyKey: ec.idempotencyKey } });
}

type CheckablePlugin = Pick<AppPlugin, 'actionChecks'>;

export async function checkAppAction(ctx: ModuleContext, orgId: Id, action: string, params: JsonObject, key: string): Promise<ActionCheckResult> {
  const slug = action.split('.')[0] ?? '';
  const marketplace = ctx.services.optional('marketplace');
  let handle: { plugin: unknown; context: AppContext } | null = null;
  if (marketplace) {
    try {
      handle = await marketplace.getAppContext({ orgId, slug });
    } catch (err) {
      ctx.log.debug({ err, slug }, 'app context unavailable for action check');
    }
  }
  if (!handle) {
    const apps = ctx.services.optional('apps');
    if (apps) return apps.checkAction(orgId, action, params, key);
    return { status: 'unknown', reason: `App "${slug}" is unavailable; cannot check whether the action ${action} was done` };
  }
  const checker = (handle.plugin as CheckablePlugin).actionChecks?.[action];
  if (!checker) return { status: 'unknown', reason: `The installed version of the app "${slug}" cannot check whether the action ${action} was done (update it in the Marketplace)` };
  try {
    return await checker.check(handle.context, params, key);
  } catch (err) {
    return { status: 'unknown', reason: `Could not check the effect of the action ${action}: ${errorMessage(err)}` };
  }
}

export async function checkActionEffect(ctx: ModuleContext, run: RunRow, action: string, params: JsonObject, key: string): Promise<ActionCheckResult> {
  const builtin = BUILTIN_ACTIONS[action];
  if (builtin) {
    if (!builtin.check) return { status: 'unknown', reason: `Cannot check automatically whether the action ${action} was done` };
    try {
      return await builtin.check(ctx, run, params, key);
    } catch (err) {
      return { status: 'unknown', reason: `Could not check the effect of the action ${action}: ${errorMessage(err)}` };
    }
  }
  return checkAppAction(ctx, run.orgId, action, params, key);
}

export function actionParams(input: JsonObject): JsonObject {
  return (input['params'] && typeof input['params'] === 'object' && !Array.isArray(input['params']) ? input['params'] : {}) as JsonObject;
}

async function withArtifact(ec: ExecContext, output: JsonObject): Promise<JsonObject> {
  const spec = artifactSpec(ec.input, ec.node);
  if (!spec) return output;
  const art = await ec.saveArtifact({ name: spec.name, title: spec.title, docType: spec.docType, body: '```json\n' + JSON.stringify(output, null, 2) + '\n```' });
  return { ...output, artifact: { id: art.id, name: art.name, docId: art.docId } };
}

export const actionExecutor: Executor = async (ec) => {
  const action = s(ec.input['action']);
  if (!action) return { status: 'failed', error: 'No action chosen' };
  const params = actionParams(ec.input);
  const builtin = BUILTIN_ACTIONS[action];
  if (ec.run.revisionOf && !ec.recovered) {
    const earlier = await repeatedEffect(ec.ctx.db, ec.run, ec.node.id, action);
    if (earlier) {
      const when = earlier.at ? ` (${earlier.at.slice(0, 16).replace('T', ' ')} UTC)` : '';
      return {
        status: 'needs_review',
        reason: `This step already ran the action ${earlier.action} in run ${earlier.runId.slice(0, 8)}${when}. Run it again? "Retry" runs it again in this revision, "Mark as done" keeps the earlier effect.`,
        output: { ...(earlier.output ?? {}), repeatOf: { runId: earlier.runId, stepId: earlier.stepId } },
      };
    }
  }
  const retries = Math.min(Math.max(num(ec.input['retries'], 0), 0), 5);
  let lastError = '';
  for (let attempt = 0; attempt <= retries && !ec.signal.aborted; attempt++) {
    if (attempt > 0) {
      ec.log(`Retrying the action (${attempt + 1}/${retries + 1})`);
      await sleep(Math.min(2000 * attempt, 10_000), ec.signal);
    }
    if (ec.recovered || attempt > 0) {
      const found = await checkActionEffect(ec.ctx, ec.run, action, params, ec.idempotencyKey);
      if (found.status === 'found') {
        ec.log(`Action ${action} was already done (key ${ec.idempotencyKey}); not repeating it`);
        return { status: 'succeeded', output: await withArtifact(ec, { ...found.output, idempotent: true }) };
      }
      if (found.status === 'unknown' && ec.recovered && attempt === 0) ec.log(`Cannot check the effect: ${found.reason}`);
    }
    try {
      ec.log(`Action ${action}`);
      await ec.setMeta({ actionStartedAt: new Date().toISOString(), actionAttempt: attempt + 1 });
      if (builtin) {
        const out = await builtin.run(ec, params);
        if (out.status !== 'failed') return out;
        lastError = out.error;
        continue;
      }
      const output = await runAppAction(ec, action, params);
      return { status: 'succeeded', output: await withArtifact(ec, output) };
    } catch (err) {
      lastError = errorMessage(err);
      ec.log(`Action error: ${lastError}`);
    }
  }
  return { status: 'failed', error: lastError || 'The action failed' };
};
