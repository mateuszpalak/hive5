import type { ProviderInfo } from '@hive/contracts';
import { badRequest, sm } from '../../sdk.ts';

/** Claude CLI accepts full model ids (`claude-…`) next to the aliases in the manifest. */
const CLAUDE_MODEL_ID = /^claude-[a-z0-9.-]+$/;

/**
 * The provider exists and can run, and the model is one of its models (or a full Claude model id).
 * Shared by the agent settings and per-run overrides (PLQ-539). Throws HTTP 400.
 */
export function assertProviderModel(providers: ProviderInfo[], provider: string, model: string | null | undefined): ProviderInfo {
  const info = providers.find((p) => p.id === provider);
  if (!info) throw badRequest(sm('unknownProviderNamed', { provider }));
  if (!info.available) throw badRequest(sm('providerNamedComingSoon', { name: info.name }));
  if (model && info.models.length && !info.models.some((m) => m.id === model) && !CLAUDE_MODEL_ID.test(model)) {
    throw badRequest(sm('modelNotAvailableProvider', { model, name: info.name }));
  }
  return info;
}

/**
 * PLQ-539: provider and model of one run. Without overrides the agent's own settings are used
 * unchanged (not re-validated, as before). A provider override without a model takes that
 * provider's first (recommended) model; an override is always checked against the manifest.
 */
export async function resolveRunModel(input: {
  agent: { provider: string; model: string };
  provider?: string | undefined;
  model?: string | undefined;
  providers: () => Promise<ProviderInfo[]>;
}): Promise<{ provider: string; model: string | null }> {
  const provider = input.provider?.trim() || input.agent.provider;
  const requestedModel = input.model?.trim() || undefined;
  const sameProvider = provider === input.agent.provider;
  if (sameProvider && (!requestedModel || requestedModel === input.agent.model)) return { provider, model: input.agent.model || null };
  const info = assertProviderModel(await input.providers(), provider, requestedModel);
  if (requestedModel) return { provider, model: requestedModel };
  return { provider, model: sameProvider ? input.agent.model || null : (info.models[0]?.id ?? null) };
}
