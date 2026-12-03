import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { exhaustedLimitWindow, payerBlockReason, RUNNER_JUDGE_LIMITS, type AgentsService, type QuickJudgeInput, type QuickJudgeResult, type RunnerJudgeOutcome } from '@hive/contracts';
import type { ProviderModel } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import type { ProvidersServiceImpl } from './providers.ts';

/** a judge call that takes longer than this is abandoned (the message just stays unanswered) */
const JUDGE_TIMEOUT_MS = 45_000;
/** PLQ-528: the longest a caller may ask for (a workflow draft on the default model) */
const MAX_TIMEOUT_MS = RUNNER_JUDGE_LIMITS.maxTimeoutMs;
/** the model a device judge uses for `cheapest` when the Claude plugin lists none (a CLI alias) */
const DEVICE_CHEAPEST_FALLBACK = 'haiku';

/** The provider's cheapest model: Haiku-like ids/labels first; undefined = the provider default. */
export function cheapestModel(models: ProviderModel[]): string | undefined {
  return (models.find((m) => /haiku/i.test(m.id) || /haiku/i.test(m.label)) ?? models.find((m) => /mini|small|fast|szybk/i.test(`${m.id} ${m.label}`)))?.id;
}

/**
 * PLQ-571 (D60 f2): `agents.quickJudge`. The call runs as a judge job (`judge.start`, HIVE5-CORE
 * §10.7) on an online device **the payer owns**, on that device's own Claude login: one turn, no
 * tools, no workspace, bounded prompt and answer, a timeout. Nothing is sent when the payer's last
 * known limit is used up. No online device: `no_device` (the router logs `payer_skipped`, the
 * workflow draft asks to connect a device, the review judge falls back to its heuristic).
 *
 * Only the transitional server mode (`HIVE_LEGACY_SERVER_RUNTIME=1`, D60 h2) keeps the old
 * in-process call (`createServerQuickJudge`) for a payer without an online device.
 */
export function createQuickJudge(ctx: ModuleContext, providers: ProvidersServiceImpl): NonNullable<AgentsService['quickJudge']> {
  const onServer = createServerQuickJudge(ctx, providers);
  const legacy = ctx.config.modules.legacyServerRuntime;
  return async (input: QuickJudgeInput): Promise<QuickJudgeResult> => {
    const payer = input.payerUserId;
    const provider = input.provider ?? 'claude';
    const limits = (await providers.latestLimits([payer], provider).catch(() => null))?.get(payer) ?? null;
    if (exhaustedLimitWindow(limits)) return { ok: false, reason: 'limit' };
    if (input.system.length > RUNNER_JUDGE_LIMITS.systemChars || input.prompt.length > RUNNER_JUDGE_LIMITS.promptChars) return { ok: false, reason: 'error', error: 'The judging prompt is too long' };
    const runners = ctx.services.optional('runners');
    const outcome: RunnerJudgeOutcome = runners?.judge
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
          .catch((err: unknown): RunnerJudgeOutcome => ({ ok: false, reason: 'error', error: (err as Error).message }))
      : { ok: false, reason: 'no_device' };
    if (outcome.ok) return { ok: true, text: outcome.text, model: outcome.model };
    if (outcome.reason !== 'error') {
      if (legacy) return onServer(input);
      return outcome.reason === 'outdated' ? { ok: false, reason: 'device_outdated', error: outcome.error ?? 'Update the Hive5 app on your device' } : { ok: false, reason: 'no_device' };
    }
    const blocked = payerBlockReason(outcome.error);
    // `no_runner` (D60, PLQ-573) is a run's reason; a judge without a device says `no_device`
    if (blocked) return blocked === 'no_runner' ? { ok: false, reason: 'no_device' } : { ok: false, reason: blocked };
    if (outcome.code === 'timeout') return { ok: false, reason: 'error', error: 'Judging timed out' };
    if (outcome.code === 'busy' || outcome.code === 'unavailable') return { ok: false, reason: 'unavailable', error: outcome.error ?? 'The device cannot judge now' };
    return { ok: false, reason: 'error', error: outcome.error ?? 'Judging failed' };
  };
}

function timeoutOf(input: QuickJudgeInput): number {
  return input.timeoutMs && input.timeoutMs > 0 ? Math.max(RUNNER_JUDGE_LIMITS.minTimeoutMs, Math.min(input.timeoutMs, MAX_TIMEOUT_MS)) : JUDGE_TIMEOUT_MS;
}

/** The Claude plugin's cheapest model for a device judge (a device runs Claude Code only). */
async function deviceCheapestModel(providers: ProvidersServiceImpl): Promise<string> {
  const plugin = await providers.plugin('claude').catch(() => null);
  return (plugin && cheapestModel(plugin.models)) ?? DEVICE_CHEAPEST_FALLBACK;
}

/**
 * Idea F3, the transitional server path (D60 h2 only): one small, tool-less turn on the cheapest
 * model of the provider, in the server process, on the payer's login stored on the server
 * (PLQ-414). No account / exhausted limit → `{ ok: false }` without calling anything; never falls
 * back to someone else's account.
 */
export function createServerQuickJudge(ctx: ModuleContext, providers: ProvidersServiceImpl): NonNullable<AgentsService['quickJudge']> {
  return async (input: QuickJudgeInput): Promise<QuickJudgeResult> => {
    const provider = input.provider ?? 'claude';
    const payer = input.payerUserId;
    try {
      const account = await providers.serverStatus(payer, provider);
      if (!account.connected) return { ok: false, reason: 'no_account' };
    } catch (err) {
      return { ok: false, reason: 'unavailable', error: (err as Error).message };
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
      // PLQ-528: `default` leaves the model to the provider (a larger structured answer)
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
        // the server path (transitional mode) runs in this process: `no_runner` (D60) cannot happen here
        return blocked && blocked !== 'no_runner' ? { ok: false, reason: blocked } : { ok: false, reason: 'error', error: error ?? 'Judging failed' };
      }
      return { ok: true, text: text || deltas, model: model ?? null };
    } catch (err) {
      const message = (err as Error).message;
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
