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
