import type { Id } from '../primitives.ts';
import type { RemoteAgent, RemoteAgentMentionable, RemoteAgentTask, SendToRemoteAgentInput } from '../a2a.ts';

export interface A2AService {
  listRemoteAgents(orgId: Id): Promise<RemoteAgent[]>;
  getRemoteAgent(remoteAgentId: Id): Promise<RemoteAgent | null>;
  getRemoteAgentBySlug(orgId: Id, slug: string): Promise<RemoteAgent | null>;
  send(input: SendToRemoteAgentInput): Promise<RemoteAgentTask>;
  cancel(taskId: Id, actingUserId: Id): Promise<RemoteAgentTask>;
  mentionables(orgId: Id): Promise<RemoteAgentMentionable[]>;
}
