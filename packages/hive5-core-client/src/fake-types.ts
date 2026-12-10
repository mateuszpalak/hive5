import type { Duplex } from 'node:stream';
import type { AgentRunEvent, TokenUsage } from '@hive/contracts';
import type { CoreApproval, CoreMethod, CoreMethods, CoreSession, EventsSubscribeParams, SessionSendMode } from './protocol.ts';
import type { FakeState } from './fake-state.ts';

export interface FakeTurnContext {
  readonly session: Readonly<CoreSession>;
  readonly turn: number;
  readonly input: string;
  readonly mode: SessionSendMode | 'start' | 'recovery';
  readonly signal: AbortSignal;
  emit(event: Exclude<AgentRunEvent, { type: 'status' } | { type: 'done' }>): void;
  text(text: string): void;
  requestApproval(input: { tool: string; input?: unknown; title?: string; detail?: string }): Promise<{ decision: 'allow' | 'deny'; message: string | null }>;
  readonly steers: string[];
  nextSteer(): Promise<string>;
  sleep(ms: number): Promise<void>;
}

export interface FakeTurnOutcome {
  status?: 'succeeded' | 'failed';
  result?: string | null;
  error?: string | null;
  usage?: TokenUsage | null;
}

export type FakeAgentScript = (turn: FakeTurnContext) => Promise<FakeTurnOutcome | void>;

export interface FakeCoreOptions {
  agentScript?: FakeAgentScript;
  journalLimit?: number;
  version?: string;
  workspaceRoots?: string[];
  maxSessions?: number;
  latencyMs?: number;
  extraFeatures?: string[];
  contractRevision?: number | null;
  capabilities?: readonly string[];
}

export type ResolvedFakeOptions = Required<Omit<FakeCoreOptions, 'workspaceRoots' | 'latencyMs' | 'extraFeatures'>> & { workspaceRoots: string[]; latencyMs: number; extraFeatures: string[] };

export interface Connection {
  id: string;
  stream: Duplex;
  hello: boolean;
  subscriptions: Map<string, EventsSubscribeParams>;
  attachments: Map<string, { sessionId: string; mode: 'observe' | 'control' }>;
}

export interface PendingApproval {
  approval: CoreApproval;
  resolve: (r: { decision: 'allow' | 'deny'; message: string | null }) => void;
}

export interface AgentRuntime {
  abort: AbortController | null;
  steers: string[];
  steerWaiters: ((text: string) => void)[];
  queue: { text: string; mode: SessionSendMode }[];
  approvals: Map<string, PendingApproval>;
  recoveryPrompt: string | null;
  running: Promise<void> | null;
}

export interface TerminalRuntime {
  lines: string[];
  current: string;
  outputSeq: number;
  exited: boolean;
}

export interface SessionState {
  session: CoreSession;
  agent: AgentRuntime | null;
  terminal: TerminalRuntime | null;
  idempotencyKey: string | null;
}

export type FakeParams = Record<string, unknown>;
export type FakeReply<M extends CoreMethod> = { result: CoreMethods[M]['result']; after?: () => void };
export type FakeHandler<M extends CoreMethod> = (st: FakeState, conn: Connection, p: FakeParams) => FakeReply<M>;
export type FakeMethodTable = { [M in CoreMethod]: FakeHandler<M> };
