import { describe, expect, it, vi } from 'vitest';
import type { ProviderInfo } from '@hive/contracts';
import { assertProviderModel, resolveRunModel } from '../run-model.ts';

/** PLQ-539: provider and model of one run (pure: no DB, no plugins). */

function provider(id: string, models: string[], extra: Partial<ProviderInfo> = {}): ProviderInfo {
  return {
    id,
    name: id === 'claude' ? 'Claude' : id === 'codex' ? 'Codex' : id,
    version: '1.0.0',
    available: true,
    models: models.map((m) => ({ id: m, label: m })),
    ...extra,
  } as ProviderInfo;
}

const PROVIDERS = [provider('claude', ['sonnet', 'opus', 'haiku']), provider('codex', ['default', 'gpt-6.2-sol']), provider('gemini', [], { available: false })];
const agent = { provider: 'claude', model: 'sonnet' };

describe('resolveRunModel', () => {
  it("without overrides uses the agent's settings and does not look at the providers", async () => {
    const providers = vi.fn(async () => PROVIDERS);
    expect(await resolveRunModel({ agent, providers })).toEqual({ provider: 'claude', model: 'sonnet' });
    expect(await resolveRunModel({ agent, provider: 'claude', model: 'sonnet', providers })).toEqual({ provider: 'claude', model: 'sonnet' });
    expect(providers).not.toHaveBeenCalled();
  });

  it('a model override on the same provider is checked against its models', async () => {
    const providers = async () => PROVIDERS;
    expect(await resolveRunModel({ agent, model: 'opus', providers })).toEqual({ provider: 'claude', model: 'opus' });
    expect(await resolveRunModel({ agent, model: 'claude-opus-4-1', providers })).toEqual({ provider: 'claude', model: 'claude-opus-4-1' });
    await expect(resolveRunModel({ agent, model: 'gpt-6.2-sol', providers })).rejects.toMatchObject({ status: 400 });
  });

  it("a provider override without a model takes that provider's first (recommended) model", async () => {
    expect(await resolveRunModel({ agent, provider: 'codex', providers: async () => PROVIDERS })).toEqual({ provider: 'codex', model: 'default' });
  });

  it('a provider override with a model: the model must belong to that provider', async () => {
    const providers = async () => PROVIDERS;
    expect(await resolveRunModel({ agent, provider: 'codex', model: 'gpt-6.2-sol', providers })).toEqual({ provider: 'codex', model: 'gpt-6.2-sol' });
    await expect(resolveRunModel({ agent, provider: 'codex', model: 'opus', providers })).rejects.toMatchObject({ status: 400 });
  });

  it('refuses an unknown provider and one that is not available yet', async () => {
    const providers = async () => PROVIDERS;
    await expect(resolveRunModel({ agent, provider: 'nope', providers })).rejects.toMatchObject({ status: 400 });
    await expect(resolveRunModel({ agent, provider: 'gemini', providers })).rejects.toMatchObject({ status: 400 });
  });
});

describe('assertProviderModel', () => {
  it('accepts any model of a provider that lists none', () => {
    expect(assertProviderModel([provider('x', [])], 'x', 'anything').id).toBe('x');
  });
});
