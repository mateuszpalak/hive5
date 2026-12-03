import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { exhaustedLimitWindow, payerBlockReason, type AgentsService, type QuickJudgeInput, type QuickJudgeResult } from '@hive/contracts';
import type { ProviderModel } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import type { ProvidersServiceImpl } from './providers.ts';

/** a judge call that takes longer than this is abandoned (the message just stays unanswered) */
const JUDGE_TIMEOUT_MS = 45_000;
/** PLQ-528: the longest a caller may ask for (a workflow draft on the default model) */
const MAX_TIMEOUT_MS = 5 * 60_000;

/** The provider's cheapest model: Haiku-like ids/labels first; undefined = the provider default. */
export function cheapestModel(models: ProviderModel[]): string | undefined {
  return (models.find((m) => /haiku/i.test(m.id) || /haiku/i.test(m.label)) ?? models.find((m) => /mini|small|fast|szybk/i.test(`${m.id} ${m.label}`)))?.id;
}

/**
 * Idea F3: one small, tool-less turn on the cheapest model of the provider, paid by the payer
 * (PLQ-414). No account / exhausted limit → `{ ok: false }` without calling anything; never falls
 * back to someone else's account.
 */
export function createQuickJudge(ctx: ModuleContext, providers: ProvidersServiceImpl): NonNullable<AgentsService['quickJudge']> {
  return async (input: QuickJudgeInput): Promise<QuickJudgeResult> => {
    const provider = input.provider ?? 'claude';
    const payer = input.payerUserId;
    try {
      const account = await providers.status(payer, provider);
      if (!account.connected) return { ok: false, reason: 'no_account' };
    } catch (err) {
      return { ok: false, reason: 'unavailable', error: (err as Error).message };
    }
    const limits = (await providers.latestLimits([payer], provider).catch(() => null))?.get(payer) ?? null;
    if (exhaustedLimitWindow(limits)) return { ok: false, reason: 'limit' };

    const abort = new AbortController();
    const timeoutMs = input.timeoutMs && input.timeoutMs > 0 ? Math.min(input.timeoutMs, MAX_TIMEOUT_MS) : JUDGE_TIMEOUT_MS;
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
        // the judge runs in the server process: `no_runner` (D60) cannot happen here (PLQ-571 moves it)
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
