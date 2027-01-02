import type { AgentDecision, AgentDecisionInput, FlowBudget, FlowBudgetCheck, FlowBudgetState, LongFlowRequest } from '../agent-decisions.ts';
import type { Agent } from '../agents.ts';
import type { AgentChainLimits } from '../limit-guard.ts';
import type { AgentRun, AgentRunContext, AgentRunEvent, RunStatus } from '../runs.ts';
import type { Id } from '../primitives.ts';
import type { ProviderAccountStatus, ProviderLimits } from '../providers.ts';
import type { Attachment } from '../chat.ts';
import type { ReviewerChoice, ReviewerSpec } from '../code-review.ts';
import type { VersionFiles } from '../command-check.ts';
import type { ResultVersionRef } from '../result-review.ts';
import type { QuickJudgeInput, QuickJudgeResult } from '../quick-judge.ts';
import type { AgentsUsageService } from '../agents-v3.ts';

export interface RunAgentOptions {
  prompt: string;
  actingUserId: Id;
  context?: AgentRunContext;
  provider?: string;
  reviewer?: ReviewerSpec | null;
  model?: string;
  signal?: AbortSignal;
  attachments?: Attachment[];
  idempotencyKey?: string;
  runnerTarget?: string;
  maxTurns?: number;
  executorUserId?: Id;
  longFlow?: LongFlowRequest;
  approveOnce?: Id;
  waitForMe?: boolean;
}

export interface AgentRunResult {
  runId: Id;
  status: RunStatus;
  result: string | null;
  error: string | null;
}

export interface AgentRunHandle {
  runId: Id;
  agentId: Id;
  provider?: string;
  model?: string | null;
  reviewer?: ReviewerChoice;
  events: AsyncIterable<AgentRunEvent>;
  onEvent(listener: (event: AgentRunEvent) => void): () => void;
  done: Promise<AgentRunResult>;
  cancel(reason?: string): Promise<void>;
}

export interface AgentWorkAtCommit {
  runId: Id;
  committedBy: 'agent' | 'hive5';
}

export interface AgentRunCommits {
  start: string | null;
  end: string | null;
}

export interface AgentsService {
  runAgent(agentId: Id, options: RunAgentOptions): Promise<AgentRunHandle>;
  getAgent(agentId: Id): Promise<Agent | null>;
  getAgentBySlug(orgId: Id, slug: string): Promise<Agent | null>;
  canReadRun(userId: Id, runId: Id): Promise<boolean>;
  listAgents(orgId: Id): Promise<Agent[]>;
  getRun(runId: Id): Promise<AgentRun | null>;
  workAtCommit(orgId: Id, sha: string): Promise<AgentWorkAtCommit | null>;
  runCommits(runId: Id): Promise<AgentRunCommits>;
  chainLimits(orgId: Id): Promise<AgentChainLimits>;
  cancelRun(runId: Id, reason?: string): Promise<void>;
  eraseConversationRuns(input: { orgId: Id; conversationId: Id }): Promise<{ runs: number }>;
  steerRun(runId: Id, text: string, author: { id: Id; name: string }): Promise<void>;
  usage: AgentsUsageService;
  quickJudge(input: QuickJudgeInput): Promise<QuickJudgeResult>;
  proposeInstructionsChange(input: { agentId: Id; runId: Id | null; actingUserId: Id; instructions: string; rationale: string }): Promise<{ proposalId: Id; ownerName: string | null }>;
  announceMemorySuggestion(input: { agentId: Id; giverId: Id | null; content: string }): Promise<void>;
  checkChain(input: { orgId: Id; channelId: Id; chainId: Id; payerId: Id; triggerMessageId: Id; agentIds: Id[] }): Promise<{ allowed: boolean }>;
  recordDecision(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
  checkFlowBudget(input: { orgId: Id; flowId: Id; payerId: Id; budget: FlowBudget; providers?: string[]; workflowRunId?: Id | null; startingRuns?: number }): Promise<FlowBudgetCheck>;
  getFlowBudget(flowId: Id): Promise<FlowBudgetState | null>;
  filesOfVersion(input: { orgId: Id; versionId: Id }): Promise<VersionFiles | null>;
  latestResultVersion(input: { orgId: Id; workflowRunIds: Id[] }): Promise<ResultVersionRef | null>;
}

export interface ProvidersService {
  list(): Promise<{ id: string; name: string; version: string; available: boolean }[]>;
  status(userId: Id, provider: string): Promise<ProviderAccountStatus>;
  logout(userId: Id, provider: string): Promise<void>;
  limits(userId: Id, provider: string, options?: { force?: boolean; deviceId?: Id }): Promise<ProviderLimits>;
  configDir(userId: Id, provider: string): string;
  recordLimits(userId: Id, provider: string, limits: ProviderLimits, origin?: { runId?: Id; deviceId?: Id }): Promise<void>;
  removeServerLogin(userId: Id, provider: string): Promise<{ removed: boolean }>;
  latestLimits(userIds: Id[], provider: string, scope?: LimitsScope): Promise<Map<Id, ProviderLimits>>;
}

export interface LimitsScope {
  runId?: Id;
  deviceId?: Id;
}
