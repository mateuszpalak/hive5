import { isGuideAgent, type Id } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import { conflict, notFound, sm } from '../../sdk.ts';
import * as repo from './repo.ts';
import type { AgentDetails } from './types.ts';

export type AgentChange = 'edit' | 'disable' | 'remove';

export async function liveAgent(db: Queryable, agentId: Id, change: AgentChange): Promise<AgentDetails> {
  const agent = await repo.getAgent(db, agentId);
  if (!agent || agent.archivedAt) throw notFound(sm('agentNotFound'));
  if (change !== 'edit' && isGuideAgent(agent)) throw conflict(sm('guideAgentStays'));
  return agent;
}
