import type { z } from 'zod';
import type { AgentPermissionMode, AgentRunEvent, AutomationDeliveryProblem, Id, JsonObject, ProviderAccountStatus, ProviderLimits, ProviderLoginStart, RunGuardSpec } from '@hive/contracts';
import type { Manifest, SettingsField } from './manifest.ts';

export interface PluginLogger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  child?(bindings: Record<string, unknown>): PluginLogger;
}

export interface PluginHost {
  manifest: Manifest;
  dir: string;
  dataDir: string;
  hiveDataDir: string;
  log: PluginLogger;
  baseUrl: string;
}

export interface ToolCallContext {
  orgId: Id;
  actingUserId: Id;
  agentId?: Id;
  runId?: Id;
  projectId?: Id;
  signal?: AbortSignal;
}

export interface ToolImage {
  mimeType: string;
  dataBase64: string;
}

export type ToolResult = { content: string; isError?: boolean; images?: ToolImage[] } | { content: JsonObject | unknown[]; isError?: boolean; images?: ToolImage[] };

export interface ToolDefinition<I extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  inputSchema: I;
  readOnly?: boolean;
  handler(input: z.infer<I>, ctx: ToolCallContext): Promise<ToolResult>;
}

export function defineTool<I extends z.ZodType>(tool: ToolDefinition<I>): ToolDefinition<I> {
  return tool;
}

export interface ProviderUserContext {
  userId: Id;
  configDir: string;
  log: PluginLogger;
  signal?: AbortSignal;
}

export interface ProviderModel {
  id: string;
  label: string;
}

export type McpServerSpec = { type: 'http'; url: string; headers?: Record<string, string> } | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

export interface ProviderSessionOptions {
  guards?: RunGuardSpec;
  cwd: string;
  model?: string;
  systemPrompt: string;
  tools: ToolDefinition[];
  toolContext: ToolCallContext;
  mcpServers?: Record<string, McpServerSpec>;
  permissionMode: AgentPermissionMode;
  requestApproval?: (request: { tool: string; input: unknown; title: string }) => Promise<boolean>;
  planMode?: boolean;
  submitPlan?: (plan: string) => Promise<string>;
  resumeSessionId?: string;
  env?: Record<string, string>;
  maxTurns?: number;
  sandbox?: { allowedRoots: string[]; deniedPaths: string[] };
}

export interface ProviderSession {
  readonly id: string | null;
  run(prompt: string, options?: { signal?: AbortSignal }): AsyncIterable<AgentRunEvent>;
  interrupt(): Promise<void>;
  close(): Promise<void>;
}

export interface ProviderPlugin {
  id: string;
  name: string;
  models: ProviderModel[];
  login: {
    start(ctx: ProviderUserContext): Promise<ProviderLoginStart>;
    complete(ctx: ProviderUserContext, input: { loginId: string; code: string }): Promise<ProviderAccountStatus>;
  };
  status(ctx: ProviderUserContext): Promise<ProviderAccountStatus>;
  logout(ctx: ProviderUserContext): Promise<void>;
  limits(ctx: ProviderUserContext, options?: { force?: boolean }): Promise<ProviderLimits>;
  pushLimits?(ctx: ProviderUserContext, limits: ProviderLimits): void;
  createSession(ctx: ProviderUserContext, options: ProviderSessionOptions): Promise<ProviderSession>;
  dispose?(): Promise<void>;
}

export interface PluginKv {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface AppContext<S = JsonObject> {
  orgId: Id;
  settings: S;
  log: PluginLogger;
  kv: PluginKv;
  fetch: typeof fetch;
  emit(event: string, payload: JsonObject): Promise<void>;
}

export interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  rawBody: string;
  body: unknown;
  query: Record<string, string>;
}

export interface WebhookEvent {
  event: string;
  payload: JsonObject;
}

export interface ActionDefinition<S = JsonObject, I extends z.ZodType = z.ZodType> {
  description: string;
  inputSchema: I;
  run(ctx: AppContext<S>, input: z.infer<I>): Promise<JsonObject>;
}

export function defineAction<S, I extends z.ZodType>(def: ActionDefinition<S, I>): ActionDefinition<S> {
  return { description: def.description, inputSchema: def.inputSchema, run: (ctx, input) => def.run(ctx, def.inputSchema.parse(input)) };
}

export interface SyncJob<S = JsonObject> {
  id: string;
  schedule: string;
  run(ctx: AppContext<S>): Promise<void>;
}

export type ActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };

export interface ActionCheck<S = JsonObject> {
  check(ctx: AppContext<S>, input: Record<string, unknown>, idempotencyKey: string): Promise<ActionCheckResult>;
}

export interface PollInput {
  cursor: string | null;
  params: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface PollResult {
  events: WebhookEvent[];
  cursor: string | null;
}

export interface AppPoller<S = JsonObject> {
  description: string;
  events: string[];
  defaultIntervalSeconds: number;
  paramsSchema?: { safeParse(value: unknown): { success: true } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } };
  poll(ctx: AppContext<S>, input: PollInput): Promise<PollResult>;
}

export type AppDeliveryProblem = Omit<AutomationDeliveryProblem, 'kind'> & { kind: 'permission' | 'webhook_event' };

export interface AppPlugin<S = JsonObject> {
  slug: string;
  name: string;
  settingsSchema: z.ZodType<S>;
  settingsFields: SettingsField[];
  testConnection?(ctx: AppContext<S>): Promise<{ ok: boolean; message: string }>;
  tools?(ctx: AppContext<S>): ToolDefinition[];
  actions?: Record<string, ActionDefinition<S>>;
  webhook?: {
    verify(ctx: AppContext<S>, req: WebhookRequest): Promise<boolean> | boolean;
    handle(ctx: AppContext<S>, req: WebhookRequest): Promise<WebhookEvent[]>;
    problems?(ctx: AppContext<S>): Promise<AppDeliveryProblem[]>;
  };
  syncJobs?: SyncJob<S>[];
  actionChecks?: Record<string, ActionCheck<S>>;
  pollers?: Record<string, AppPoller<S>>;
  dispose?(): Promise<void>;
}

export type ReliableAppPlugin<S = JsonObject> = AppPlugin<S> & Required<Pick<AppPlugin<S>, 'actionChecks' | 'pollers'>>;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the settings type S is erased at the module boundary; the host parses settings with the plugin's own settingsSchema
type ErasedAppPlugin = AppPlugin<any>;

export type PluginModule =
  { kind: 'provider'; create(host: PluginHost): ProviderPlugin | Promise<ProviderPlugin> } | { kind: 'app'; create(host: PluginHost): ErasedAppPlugin | Promise<ErasedAppPlugin> };

export function defineProviderPlugin(create: (host: PluginHost) => ProviderPlugin | Promise<ProviderPlugin>): PluginModule {
  return { kind: 'provider', create };
}

export function defineAppPlugin<S>(create: (host: PluginHost) => AppPlugin<S> | Promise<AppPlugin<S>>): PluginModule {
  return { kind: 'app', create: create as (host: PluginHost) => ErasedAppPlugin | Promise<ErasedAppPlugin> };
}

export type AgentRuntimeKind = 'sdk' | 'terminal';

export type TerminalRuntimeStatus = 'working' | 'blocked' | 'done' | 'idle' | 'error' | 'exited';

export interface AgentRuntime {
  readonly kind: AgentRuntimeKind;
  readonly experimental: boolean;
}

export interface TerminalHandle {
  id: string;
}

export interface TerminalRuntime extends AgentRuntime {
  readonly kind: 'terminal';
  available(): Promise<boolean>;
  start(input: { argv: string[]; cwd: string; env?: Record<string, string>; labels?: Record<string, string>; name?: string }): Promise<TerminalHandle>;
  send(terminal: TerminalHandle, text: string): Promise<void>;
  wait(terminal: TerminalHandle, opts?: { timeoutMs?: number }): Promise<{ status: TerminalRuntimeStatus; ended: boolean; exitCode: number | null }>;
  read(terminal: TerminalHandle, lines?: number): Promise<string>;
  interrupt(terminal: TerminalHandle): Promise<void>;
  kill(terminal: TerminalHandle): Promise<void>;
  close(): Promise<void>;
}
