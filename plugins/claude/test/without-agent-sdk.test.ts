import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { PluginHost, ProviderSessionOptions } from '@hive/plugin-sdk';
import { AgentSdkMissingError, loadAgentSdk } from '../0.1.1/agent-sdk.ts';
import { CLAUDE_MODELS, createClaudeProvider } from '../0.1.1/index.ts';

const log = { debug() {}, info() {}, warn() {}, error() {} };
const packageMissing = () => Promise.reject(Object.assign(new Error("Cannot find package '@anthropic-ai/claude-agent-sdk'"), { code: 'ERR_MODULE_NOT_FOUND' }));

vi.mock('@anthropic-ai/claude-agent-sdk', () => {
  throw new Error('the plugin must not load the Agent SDK on import');
});

describe('Claude provider without the Agent SDK (D178)', () => {
  it('loads and answers everything the server asks for', async () => {
    const configDir = await mkdtemp(join(tmpdir(), 'hive-claude-no-sdk-'));
    const provider = createClaudeProvider({ log } as unknown as PluginHost, { agentSdk: () => loadAgentSdk(packageMissing) });
    const ctx = { userId: 'u1', configDir, log };
    expect(provider.models).toEqual(CLAUDE_MODELS);
    expect(await provider.status(ctx)).toMatchObject({ connected: false });
    expect(await provider.limits(ctx)).toMatchObject({ provider: 'claude', windows: [] });
    await provider.dispose?.();
    await rm(configDir, { recursive: true, force: true });
  });

  it('explains why a session cannot start on the server', async () => {
    const provider = createClaudeProvider({ log } as unknown as PluginHost, { bin: () => '/bin/true', agentSdk: () => loadAgentSdk(packageMissing) });
    const start = provider.createSession({ userId: 'u1', configDir: '/tmp/hive-none', log }, {} as ProviderSessionOptions);
    await expect(start).rejects.toBeInstanceOf(AgentSdkMissingError);
  });

  it('passes other import errors on', async () => {
    await expect(loadAgentSdk(() => Promise.reject(new Error('broken build')))).rejects.toThrow('broken build');
  });
});
