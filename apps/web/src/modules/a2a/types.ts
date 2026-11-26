import type { ExposedAgentView, Id, IsoDate, RemoteAgent, RemoteAgentTask } from '@hive/contracts';

export type { AdvertisedSkill, ExposedAgentView } from '@hive/contracts';

export interface ExposuresResponse {
  agents: ExposedAgentView[];
}

export interface RemoteAgentsResponse {
  remoteAgents: RemoteAgent[];
}

export interface RemoteAgentTestResponse {
  remoteAgent: RemoteAgent;
  task: RemoteAgentTask | null;
}
