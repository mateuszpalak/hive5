import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk';
import { ProviderError } from '@hive/plugin-sdk';

export type AgentSdk = Pick<typeof ClaudeAgentSdk, 'query' | 'createSdkMcpServer'>;

export class AgentSdkMissingError extends ProviderError {
  override name = 'AgentSdkMissingError';
  constructor() {
    super('cli_missing', 'The Claude Agent SDK is not part of this server. Agents run on your devices through Hive5 Core.');
  }
}

export async function loadAgentSdk(importSdk: () => Promise<AgentSdk> = () => import('@anthropic-ai/claude-agent-sdk')): Promise<AgentSdk> {
  try {
    return await importSdk();
  } catch (err) {
    if (err instanceof Error && 'code' in err && err.code === 'ERR_MODULE_NOT_FOUND') throw new AgentSdkMissingError();
    throw err;
  }
}
