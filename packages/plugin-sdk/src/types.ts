import type { z } from 'zod';
import type { AgentPermissionMode, AgentRunEvent, Id, JsonObject, ProviderAccountStatus, ProviderLimits, ProviderLoginStart, RunGuardSpec } from '@hive/contracts';
import type { Manifest, SettingsField } from './manifest.ts';

/** Minimal logger (pino compatible). */
export interface PluginLogger {
  debug(obj: unknown, msg?: string): void;
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
  child?(bindings: Record<string, unknown>): PluginLogger;
}

/** What the server gives a code plugin when it is loaded. */
export interface PluginHost {
  manifest: Manifest;
  /** absolute path of plugins/<slug>/<version> */
  dir: string;
  /** writable dir shared by all versions of this plugin: <HIVE_DATA_DIR>/plugins/<slug> */
  dataDir: string;
  /** HIVE_DATA_DIR */
  hiveDataDir: string;
  log: PluginLogger;
  /** public base URL of the Hive5 server (for webhook URLs, OAuth redirects) */
  baseUrl: string;
}

// ---------------------------------------------------------------------------------------------
// Tools (provider-neutral). The agents module turns them into an MCP server for the provider.
// ---------------------------------------------------------------------------------------------

export interface ToolCallContext {
  orgId: Id;
  actingUserId: Id;
  agentId?: Id;
  runId?: Id;
  projectId?: Id;
  signal?: AbortSignal;
}

export type ToolResult = { content: string; isError?: boolean } | { content: JsonObject | unknown[]; isError?: boolean };

export interface ToolDefinition<I extends z.ZodType = z.ZodType> {
  /** snake_case, unique within the provider session (apps prefix with their slug: github_get_pr) */
  name: string;
  description: string;
  inputSchema: I;
  /** read-only tools may run without approval in `ask_first` mode */
  readOnly?: boolean;
  handler(input: z.infer<I>, ctx: ToolCallContext): Promise<ToolResult>;
}

export function defineTool<I extends z.ZodType>(tool: ToolDefinition<I>): ToolDefinition<I> {
  return tool;
}

// ---------------------------------------------------------------------------------------------
// Provider plugins (Claude, Codex …)
// ---------------------------------------------------------------------------------------------

export interface ProviderUserContext {
  userId: Id;
  /** per-user, per-provider config dir, e.g. data/users/<id>/claude (CLAUDE_CONFIG_DIR) */
  configDir: string;
  log: PluginLogger;
  signal?: AbortSignal;
}

export interface ProviderModel {
  id: string;
  label: string;
}

/** External MCP server attached to a session in addition to `tools`. */
export type McpServerSpec = { type: 'http'; url: string; headers?: Record<string, string> } | { type: 'stdio'; command: string; args?: string[]; env?: Record<string, string> };

export interface ProviderSessionOptions {
  /** v3 (PLAN §15.1 p.4): guard hooks (plugins/claude ≥ 1.4.0; older plugins ignore it) */
  guards?: RunGuardSpec;
  cwd: string;
  model?: string;
  systemPrompt: string;
  /** tools served in-process to the model */
  tools: ToolDefinition[];
  toolContext: ToolCallContext;
  mcpServers?: Record<string, McpServerSpec>;
  permissionMode: AgentPermissionMode;
  /** called for tools needing approval in ask_first mode; resolve true to allow */
  requestApproval?: (request: { tool: string; input: unknown; title: string }) => Promise<boolean>;
  /**
   * PLQ-433 „Najpierw plan”: the session plans read-only (the host passes `permissionMode:
   * 'read_only'` too) and hands the finished plan over with `submitPlan` (Claude: its own plan
   * mode and `ExitPlanMode`). Only for providers whose manifest says `provider.planMode: true`.
   */
  planMode?: boolean;
  /** PLQ-433: the agent finished its plan; resolves to the message the agent gets back */
  submitPlan?: (plan: string) => Promise<string>;
  /** provider-specific session id to resume */
  resumeSessionId?: string;
  env?: Record<string, string>;
  maxTurns?: number;
  /**
   * Filesystem policy enforced on every tool call (regardless of permission mode). Defaults to
   * `{ allowedRoots: [cwd], deniedPaths: [] }`; the host adds its data dir, repo root etc.
   */
  sandbox?: { allowedRoots: string[]; deniedPaths: string[] };
}

export interface ProviderSession {
  /** provider session id (persist it to resume) */
  readonly id: string | null;
  /** run one turn; yields events and ends with a `done` event */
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
  /** usage limits (5h / 7d windows…). Implementations should cache (~4 min) and back off. */
  limits(ctx: ProviderUserContext, options?: { force?: boolean }): Promise<ProviderLimits>;
  /** v2: limits pushed by a run executed outside the plugin (hive5-core, device) — refresh caches */
  pushLimits?(ctx: ProviderUserContext, limits: ProviderLimits): void;
  createSession(ctx: ProviderUserContext, options: ProviderSessionOptions): Promise<ProviderSession>;
  dispose?(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// App plugins (integrations: GitHub, Linear, Sentry …)
// ---------------------------------------------------------------------------------------------

/** Small persistent key-value store scoped to (plugin, org). */
export interface PluginKv {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
}

export interface AppContext<S = JsonObject> {
  orgId: Id;
  /** validated installation settings (secrets decrypted) */
  settings: S;
  log: PluginLogger;
  kv: PluginKv;
  fetch: typeof fetch;
  /** emit an integration event (feeds automations: kind=webhook, source=<app slug>) */
  emit(event: string, payload: JsonObject): Promise<void>;
}

export interface WebhookRequest {
  headers: Record<string, string | string[] | undefined>;
  /** raw body (needed for signature verification) */
  rawBody: string;
  body: unknown;
  query: Record<string, string>;
}

export interface WebhookEvent {
  /** e.g. "pull_request.opened", "issue.created" */
  event: string;
  payload: JsonObject;
}

export interface ActionDefinition<S = JsonObject, I extends z.ZodType = z.ZodType> {
  description: string;
  inputSchema: I;
  run(ctx: AppContext<S>, input: z.infer<I>): Promise<JsonObject>;
}

export interface SyncJob<S = JsonObject> {
  id: string;
  /** cron expression (croner syntax) */
  schedule: string;
  run(ctx: AppContext<S>): Promise<void>;
}

/**
 * Result of an action check after a crash: did the action attempt with this idempotency key
 * already reach the integration? `found` (with the action's output), `not_found` (provably not
 * executed — or safe to repeat) or `unknown` (a person has to check: step → needs_review).
 */
export type ActionCheckResult = { status: 'found'; output: JsonObject } | { status: 'not_found' } | { status: 'unknown'; reason: string };

export interface ActionCheck<S = JsonObject> {
  check(ctx: AppContext<S>, input: Record<string, unknown>, idempotencyKey: string): Promise<ActionCheckResult>;
}

export interface PollInput {
  /** opaque cursor returned by the previous poll; null = first poll (establish a baseline, emit nothing) */
  cursor: string | null;
  params: Record<string, unknown>;
  signal?: AbortSignal;
}

export interface PollResult {
  events: WebhookEvent[];
  cursor: string | null;
}

/**
 * Pulls new items when the integration cannot deliver webhooks (no public URL). Emitted events
 * have the same names and payloads (incl. `dedupeKey`) as webhook deliveries.
 */
export interface AppPoller<S = JsonObject> {
  description: string;
  /** event names this poller emits (same as the webhook events) */
  events: string[];
  defaultIntervalSeconds: number;
  /** optional schema of `PollInput.params` (checked after templating, before `poll`) */
  paramsSchema?: { safeParse(value: unknown): { success: true } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } };
  poll(ctx: AppContext<S>, input: PollInput): Promise<PollResult>;
}

export interface AppPlugin<S = JsonObject> {
  slug: string;
  name: string;
  /** runtime validation of installation settings */
  settingsSchema: z.ZodType<S>;
  /** form rendered in the UI (usually mirrors manifest.app.settings) */
  settingsFields: SettingsField[];
  testConnection?(ctx: AppContext<S>): Promise<{ ok: boolean; message: string }>;
  tools?(ctx: AppContext<S>): ToolDefinition[];
  /** workflow `action` nodes, keyed by action name ("github.comment") */
  actions?: Record<string, ActionDefinition<S>>;
  webhook?: {
    verify(ctx: AppContext<S>, req: WebhookRequest): Promise<boolean> | boolean;
    handle(ctx: AppContext<S>, req: WebhookRequest): Promise<WebhookEvent[]>;
  };
  syncJobs?: SyncJob<S>[];
  /** v2: per action — did an attempt with this idempotency key already happen? (crash recovery) */
  actionChecks?: Record<string, ActionCheck<S>>;
  /** v2: pollers feeding automations without webhooks, keyed by poller id */
  pollers?: Record<string, AppPoller<S>>;
  dispose?(): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Plugin module shape: plugins/<slug>/<version>/index.ts default-exports one of these.
// ---------------------------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------------------------
// Agent runtimes (PLAN §11)
// ---------------------------------------------------------------------------------------------

/**
 * How an agent turn is executed: `sdk` = Claude Agent SDK session (default, ProviderSession);
 * `terminal` = an interactive CLI in a durable terminal (herdr-core `hc`) — experimental, off
 * by default, for tasks that need a real TTY.
 */
export type AgentRuntimeKind = 'sdk' | 'terminal';

/** Status words of terminal programs, mapped to Hive5 agent statuses. */
export type TerminalRuntimeStatus = 'working' | 'blocked' | 'done' | 'idle' | 'error' | 'exited';

export interface AgentRuntime {
  readonly kind: AgentRuntimeKind;
  /** experimental runtimes are never selected unless explicitly enabled */
  readonly experimental: boolean;
}

export interface TerminalHandle {
  /** runtime-specific address of the terminal (herdr: `t7`) */
  id: string;
}

export interface TerminalRuntime extends AgentRuntime {
  readonly kind: 'terminal';
  available(): Promise<boolean>;
  start(input: { argv: string[]; cwd: string; env?: Record<string, string>; labels?: Record<string, string>; name?: string }): Promise<TerminalHandle>;
  /** paste text and press Enter */
  send(terminal: TerminalHandle, text: string): Promise<void>;
  /** wait until the program stops working (or exits / times out) */
  wait(terminal: TerminalHandle, opts?: { timeoutMs?: number }): Promise<{ status: TerminalRuntimeStatus; ended: boolean; exitCode: number | null }>;
  /** screen + history as text */
  read(terminal: TerminalHandle, lines?: number): Promise<string>;
  interrupt(terminal: TerminalHandle): Promise<void>;
  kill(terminal: TerminalHandle): Promise<void>;
  close(): Promise<void>;
}
