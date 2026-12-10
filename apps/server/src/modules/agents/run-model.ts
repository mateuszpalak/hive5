import type { ProviderInfo } from '@hive/contracts';
import { badRequest, sm } from '../../sdk.ts';

const CLAUDE_MODEL_ID = /^claude-[a-z0-9.-]+$/;

export function assertProviderModel(providers: ProviderInfo[], provider: string, model: string | null | undefined): ProviderInfo {
  const info = providers.find((p) => p.id === provider);
  if (!info) throw badRequest(sm('unknownProviderNamed', { provider }));
  if (!info.available) throw badRequest(sm('providerNamedComingSoon', { name: info.name }));
  if (model && info.models.length && !info.models.some((m) => m.id === model) && !CLAUDE_MODEL_ID.test(model)) {
    throw badRequest(sm('modelNotAvailableProvider', { model, name: info.name }));
  }
  return info;
}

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
