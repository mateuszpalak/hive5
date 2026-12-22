import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import {
  DEFAULT_PROVIDER,
  exhaustedLimitWindow,
  payerBlockReason,
  RUNNER_JUDGE_LIMITS,
  type AgentsService,
  type QuickJudgeInput,
  type QuickJudgeResult,
  type RunnerJudgeOutcome,
  errorMessage,
} from '@hive/contracts';
import type { ProviderModel } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import type { ProvidersServiceImpl } from './providers.ts';

const JUDGE_TIMEOUT_MS = 45_000;
const MAX_TIMEOUT_MS = RUNNER_JUDGE_LIMITS.maxTimeoutMs;
const DEVICE_CHEAPEST_FALLBACK = 'haiku';

export function cheapestModel(models: ProviderModel[]): string | undefined {
  return (models.find((m) => /haiku/i.test(m.id) || /haiku/i.test(m.label)) ?? models.find((m) => /mini|small|fast|szybk/i.test(`${m.id} ${m.label}`)))?.id;
}

export function createQuickJudge(ctx: ModuleContext, providers: ProvidersServiceImpl): AgentsService['quickJudge'] {
  const onServer = createServerQuickJudge(ctx, providers);
  const legacy = ctx.config.legacyServerRuntime;
  return async (input: QuickJudgeInput): Promise<QuickJudgeResult> => {
    const payer = input.payerUserId;
    const provider = input.provider ?? DEFAULT_PROVIDER;
    const limits = (await providers.latestLimits([payer], provider).catch(() => null))?.get(payer) ?? null;
    if (exhaustedLimitWindow(limits)) return { ok: false, reason: 'limit' };
    if (input.system.length > RUNNER_JUDGE_LIMITS.systemChars || input.prompt.length > RUNNER_JUDGE_LIMITS.promptChars) return { ok: false, reason: 'error', error: 'The judging prompt is too long' };
    const runners = ctx.services.optional('runners');
    const outcome: RunnerJudgeOutcome = runners
      ? await runners
          .judge({
            orgId: input.orgId,
            userId: payer,
            model: input.model === 'default' ? null : await deviceCheapestModel(providers),
            system: input.system,
            prompt: input.prompt,
            timeoutMs: timeoutOf(input),
            ...(input.signal ? { signal: input.signal } : {}),
          })
          .catch((err: unknown): RunnerJudgeOutcome => ({ ok: false, reason: 'error', error: errorMessage(err) }))
      : { ok: false, reason: 'no_device' };
    if (outcome.ok) return { ok: true, text: outcome.text, model: outcome.model };
    if (outcome.reason !== 'error') {
      if (legacy) return onServer(input);
      return outcome.reason === 'outdated' ? { ok: false, reason: 'device_outdated', error: outcome.error ?? 'Update the Hive5 app on your device' } : { ok: false, reason: 'no_device' };
    }
    const blocked = payerBlockReason(outcome.error);
    if (blocked) return blocked === 'no_runner' ? { ok: false, reason: 'no_device' } : { ok: false, reason: blocked };
    if (outcome.code === 'timeout') return { ok: false, reason: 'error', error: 'Judging timed out' };
    if (outcome.code === 'busy' || outcome.code === 'unavailable') return { ok: false, reason: 'unavailable', error: outcome.error ?? 'The device cannot judge now' };
    return { ok: false, reason: 'error', error: outcome.error ?? 'Judging failed' };
  };
}

function timeoutOf(input: QuickJudgeInput): number {
  return input.timeoutMs && input.timeoutMs > 0 ? Math.max(RUNNER_JUDGE_LIMITS.minTimeoutMs, Math.min(input.timeoutMs, MAX_TIMEOUT_MS)) : JUDGE_TIMEOUT_MS;
}

async function deviceCheapestModel(providers: ProvidersServiceImpl): Promise<string> {
  const plugin = await providers.plugin('claude').catch(() => null);
  return (plugin && cheapestModel(plugin.models)) ?? DEVICE_CHEAPEST_FALLBACK;
}

export function createServerQuickJudge(ctx: ModuleContext, providers: ProvidersServiceImpl): AgentsService['quickJudge'] {
  return async (input: QuickJudgeInput): Promise<QuickJudgeResult> => {
    const provider = input.provider ?? DEFAULT_PROVIDER;
    const payer = input.payerUserId;
    try {
      const account = await providers.serverStatus(payer, provider);
      if (!account.connected) return { ok: false, reason: 'no_account' };
    } catch (err) {
      return { ok: false, reason: 'unavailable', error: errorMessage(err) };
    }
    const limits = (await providers.latestLimits([payer], provider).catch(() => null))?.get(payer) ?? null;
    if (exhaustedLimitWindow(limits)) return { ok: false, reason: 'limit' };

    const abort = new AbortController();
    const timeoutMs = timeoutOf(input);
    const timer = setTimeout(() => abort.abort(), timeoutMs);
    const onOuterAbort = () => abort.abort();
    input.signal?.addEventListener('abort', onOuterAbort, { once: true });
    const cwd = join(ctx.config.dataDir, 'tmp', 'quick-judge', randomUUID());
    let session: Awaited<ReturnType<Awaited<ReturnType<ProvidersServiceImpl['plugin']>>['createSession']>> | null = null;
    try {
      const plugin = await providers.plugin(provider);
      const model = input.model === 'default' ? undefined : cheapestModel(plugin.models);
      await mkdir(cwd, { recursive: true });
      session = await plugin.createSession(providers.userContext(payer, provider, abort.signal), {
        cwd,
        ...(model ? { model } : {}),
        systemPrompt: input.system,
        tools: [],
        toolContext: { orgId: input.orgId, actingUserId: payer },
        permissionMode: 'read_only',
        maxTurns: 1,
        sandbox: { allowedRoots: [cwd], deniedPaths: [] },
      });
      let text = '';
      let deltas = '';
      let error: string | null = null;
      let failed = false;
      for await (const event of session.run(input.prompt, { signal: abort.signal })) {
        if (event.type === 'text_delta') deltas += event.text;
        else if (event.type === 'message') text += event.text;
        else if (event.type === 'error') error = event.message;
        else if (event.type === 'rate_limit') void providers.recordLimits(payer, provider, event.limits).catch(() => {});
        else if (event.type === 'done') {
          failed = event.status !== 'succeeded';
          if (!text && event.result) text = event.result;
        }
      }
      if (abort.signal.aborted) return { ok: false, reason: 'error', error: 'Judging timed out' };
      if (failed) {
        const blocked = payerBlockReason(error);
        return blocked && blocked !== 'no_runner' ? { ok: false, reason: blocked } : { ok: false, reason: 'error', error: error ?? 'Judging failed' };
      }
      return { ok: true, text: text || deltas, model: model ?? null };
    } catch (err) {
      const message = errorMessage(err);
      const blocked = payerBlockReason(message);
      return blocked && blocked !== 'no_runner' ? { ok: false, reason: blocked } : { ok: false, reason: 'error', error: message };
    } finally {
      clearTimeout(timer);
      input.signal?.removeEventListener('abort', onOuterAbort);
      await session?.close().catch(() => {});
      await rm(cwd, { recursive: true, force: true }).catch(() => {});
    }
  };
}
