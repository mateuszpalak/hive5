import type {
  ActionProposal,
  Actor,
  OrgSetup,
  ProposedAction,
  AgentDecision,
  AgentDecisionInput,
  AgentRunContext,
  AgentStatusLine,
  DecisionMode,
  DescribedFlow,
  Id,
  OpenQuestion,
} from '@hive/contracts';
import type { ToolDefinition, ToolResult } from '@hive/plugin-sdk';
import { toolErrorText, type Logger, type ServiceRegistry } from '../../../sdk.ts';
import type { ApprovalOutcome } from '../approvals.ts';
import { FULL_CAPABILITIES, type RunCapabilities } from '../policy.ts';
import type { RunProjectRef } from '../tool-project.ts';
import type { AgentDetails } from '../types.ts';

export interface HiveToolsContext {
  services: ServiceRegistry;
  log: Logger;
  agent: Pick<AgentDetails, 'id' | 'name' | 'orgId' | 'knowledgeScope' | 'ownerId' | 'authorId'>;
  orgId: Id;
  actingUserId: Id;
  runId: Id;
  context: AgentRunContext;
  requestApproval(input: { title: string; detail: string }): Promise<ApprovalOutcome>;
  capabilities?: RunCapabilities;
  setStatusLine?(input: { emoji: string | null; text: string; expiresAt: string | null }): Promise<AgentStatusLine | null>;
  setupStatus?(): Promise<OrgSetup>;
  proposeAction?(input: { action: ProposedAction; reason: string }): Promise<{ proposal: ActionProposal } | { error: string }>;
  listOpenQuestions?(person: string | null): Promise<{ person: { id: Id; name: string } | null; questions: OpenQuestion[] }>;
  decisionMode?: DecisionMode;
  recordDecision?(decision: AgentDecisionInput): Promise<AgentDecision>;
  runProject?(): Promise<RunProjectRef | null>;
  modulesOff?: readonly string[];
  offersBrowser?: boolean;
  recordFlow?(flows: DescribedFlow[]): Promise<void>;
}

export interface ToolScope {
  c: HiveToolsContext;
  caps: RunCapabilities;
  agentActor: Actor;
  defaultProjectId: Id | undefined;
  moduleOff(id: string): Promise<boolean>;
  runProject(): Promise<RunProjectRef | null>;
}

export interface ToolDomain {
  module?: string;
  tools(s: ToolScope): ToolDefinition[];
}

export function toolScope(c: HiveToolsContext): ToolScope {
  return {
    c,
    caps: c.capabilities ?? FULL_CAPABILITIES,
    agentActor: { kind: 'agent', id: c.agent.id },
    defaultProjectId: c.context.projectId ?? (c.agent.knowledgeScope.kind === 'project' ? c.agent.knowledgeScope.projectId : undefined),
    moduleOff: async (id) =>
      (
        await c.services
          .optional('modules')
          ?.offIds(c.orgId)
          .catch((): string[] => [])
      )?.includes(id) ?? false,
    runProject: async () => (c.runProject ? await c.runProject() : null),
  };
}

export const NO_AGENT_MEMORY = 'This run has no access to the agent memory or its private knowledge; it was started by a webhook, an event or someone other than the agent owner.';
export const NO_PERSONAL_MEMORY = 'This run has no access to the personal memory or private knowledge of the person whose account it runs on; it was started by a webhook, an event or someone else.';

export const ok = (value: unknown): ToolResult => ({ content: JSON.parse(JSON.stringify(value ?? null)) as never });
export const fail = (message: string): ToolResult => ({ content: message, isError: true });
export const failWith = (c: HiveToolsContext, tool: string, err: unknown): ToolResult => fail(toolErrorText(err, c.log, { tool }));

export function unavailable(name: string): ToolResult {
  return fail(`The module "${name}" is not available on this Hive5 server.`);
}
