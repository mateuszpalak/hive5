import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { CanUseTool, McpServerConfig, Options, Query, SdkMcpToolDefinition, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { AgentRunEvent, RunStatus } from '@hive/contracts';
import type { McpServerSpec, ProviderSession, ProviderSessionOptions, ProviderUserContext, ToolCallContext, ToolDefinition, ToolResult } from '@hive/plugin-sdk';
import type { AgentSdk } from './agent-sdk.ts';
import { claudeEnv } from './cli.ts';
import { GuardController, parseGuardSpec, type GuardEvent } from './guards.ts';
import type { RateLimitInfo, UsageGate } from './limits.ts';
import { decidePermission, describeToolCall, INTERACTIVE_BUILTINS, mcpToolName, PLANNING_INTERACTIVE_BUILTINS, WRITE_BUILTINS } from './permissions.ts';
import { SandboxGuard } from './sandbox.ts';
import { SdkEventMapper } from './sdk-events.ts';

export const HIVE_MCP_SERVER = 'hive';

export type QueryFn = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => Query;

export interface SessionDeps {
  bin: string;
  gate: UsageGate;
  query: QueryFn;
  createSdkMcpServer: AgentSdk['createSdkMcpServer'];
}

export function toCallToolResult(result: ToolResult): { content: { type: 'text'; text: string }[]; isError?: boolean } {
  const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2);
  return { content: [{ type: 'text', text }], ...(result.isError ? { isError: true } : {}) };
}

export function toSdkTool(def: ToolDefinition, context: () => ToolCallContext): SdkMcpToolDefinition {
  const isObject = def.inputSchema instanceof z.ZodObject;
  const shape = isObject ? (def.inputSchema as z.ZodObject).shape : { input: def.inputSchema };
  return {
    name: def.name,
    description: def.description,
    inputSchema: shape as never,
    annotations: { readOnlyHint: def.readOnly === true },
    handler: async (args: unknown) => {
      const raw = isObject ? args : (args as { input?: unknown } | undefined)?.input;
      const parsed = def.inputSchema.safeParse(raw);
      if (!parsed.success) {
        const issues = parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
        return toCallToolResult({ content: `Invalid arguments of the tool ${def.name}: ${issues}`, isError: true });
      }
      try {
        return toCallToolResult(await def.handler(parsed.data, context()));
      } catch (err) {
        return toCallToolResult({ content: `Tool error ${def.name}: ${err instanceof Error ? err.message : String(err)}`, isError: true });
      }
    },
  };
}

function toSdkMcp(spec: McpServerSpec): McpServerConfig {
  return spec.type === 'http'
    ? { type: 'http', url: spec.url, ...(spec.headers ? { headers: spec.headers } : {}) }
    : { type: 'stdio', command: spec.command, ...(spec.args ? { args: spec.args } : {}), ...(spec.env ? { env: spec.env } : {}) };
}

export const HIVE_SKILL_MARKER = '.hive-skill';
export const SKILLS_PLUGIN_DIR = '.hive/claude-plugin';

export async function prepareSkillsPlugin(cwd: string): Promise<string | null> {
  const src = join(cwd, '.claude', 'skills');
  const dir = join(cwd, SKILLS_PLUGIN_DIR);
  await rm(dir, { recursive: true, force: true });
  if (!existsSync(src)) return null;
  const skills = (await readdir(src, { withFileTypes: true })).filter((e) => e.isDirectory() && existsSync(join(src, e.name, HIVE_SKILL_MARKER)) && existsSync(join(src, e.name, 'SKILL.md')));
  if (!skills.length) return null;
  await mkdir(join(dir, '.claude-plugin'), { recursive: true });
  await writeFile(join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'hive', version: '1.0.0', description: 'Skills assigned to the agent in Hive5' }, null, 2));
  for (const e of skills) await cp(join(src, e.name), join(dir, 'skills', e.name), { recursive: true, filter: (from) => !from.endsWith(`/${HIVE_SKILL_MARKER}`) });
  return dir;
}

export const HIVE_PLAN_MODE_INSTRUCTIONS = [
  'You work in the Hive5 "Plan first" mode: you only read and analyse, you change nothing.',
  'Do not write the plan to a file. When the plan is ready, call ExitPlanMode and pass the full plan in markdown in the `plan` argument (goal, steps, files, risks, how you will check the result).',
  'A person approves the plan in Hive5; after calling ExitPlanMode end the turn with one short sentence.',
].join('\n');

export function exitPlanModeText(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const plan = (input as { plan?: unknown }).plan;
  return typeof plan === 'string' && plan.trim() ? plan : null;
}

export function buildQueryOptions(
  ctx: ProviderUserContext,
  options: ProviderSessionOptions,
  deps: Pick<SessionDeps, 'bin' | 'createSdkMcpServer'>,
  extra: { abortController: AbortController; resume: string | null; toolContext: () => ToolCallContext; skillsPlugin?: string | null; guards?: GuardController | null },
): Options {
  const readOnlyTools = new Set(options.tools.filter((t) => t.readOnly).map((t) => mcpToolName(HIVE_MCP_SERVER, t.name)));
  const guard = new SandboxGuard(options.sandbox ?? { allowedRoots: [options.cwd], deniedPaths: [] });
  const planning = options.planMode === true && typeof options.submitPlan === 'function';
  const mode = planning ? 'read_only' : options.permissionMode;
  const canUseTool: CanUseTool = async (toolName, input, { signal }) => {
    if (planning && toolName === 'ExitPlanMode') {
      const plan = exitPlanModeText(input);
      if (!plan) return { behavior: 'deny', message: 'Pass the full plan (markdown) in the `plan` argument of the ExitPlanMode tool.' };
      const message = await options.submitPlan!(plan);
      return { behavior: 'deny', message };
    }
    const fs = guard.checkTool(toolName, input);
    if (!fs.ok) return { behavior: 'deny', message: fs.reason ?? 'Operation blocked by the Hive5 sandbox.' };
    const decision = decidePermission(mode, toolName, readOnlyTools);
    if (decision === 'allow') return { behavior: 'allow', updatedInput: input };
    if (decision === 'deny') {
      return {
        behavior: 'deny',
        message: INTERACTIVE_BUILTINS.includes(toolName)
          ? 'This tool is not available in Hive5: ask the user in your reply or with the request_approval tool.'
          : planning
            ? '"Plan first" mode: until a person approves the plan, you work read-only, so this operation is blocked.'
            : 'This agent works in read-only mode: this operation is not allowed.',
      };
    }
    if (!options.requestApproval) return { behavior: 'deny', message: 'The operation needs a human approval, and this run does not support it.' };
    const approved = await options.requestApproval({ tool: toolName, input, title: describeToolCall(toolName, input) });
    if (signal.aborted) return { behavior: 'deny', message: 'Interrupted.', interrupt: true };
    return approved ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'The user did not allow this operation. Propose another solution or finish.' };
  };

  const mcpServers: Record<string, McpServerConfig> = {};
  for (const [name, spec] of Object.entries(options.mcpServers ?? {})) mcpServers[name] = toSdkMcp(spec);
  if (options.tools.length) {
    mcpServers[HIVE_MCP_SERVER] = deps.createSdkMcpServer({
      name: HIVE_MCP_SERVER,
      version: '1.0.0',
      instructions: 'Hive5 tools: organization knowledge, memory, tasks, team chat and approvals.',
      tools: options.tools.map((t) => toSdkTool(t, extra.toolContext)),
      alwaysLoad: true,
    });
  }

  return {
    cwd: options.cwd,
    ...(options.model ? { model: options.model } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: options.systemPrompt },
    mcpServers,
    permissionMode: planning ? 'plan' : 'default',
    ...(planning ? { planModeInstructions: HIVE_PLAN_MODE_INSTRUCTIONS } : {}),
    canUseTool,
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (hookInput) => {
              if (hookInput.hook_event_name !== 'PreToolUse') return {};
              const res = guard.checkTool(hookInput.tool_name, hookInput.tool_input);
              if (res.ok) return {};
              return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: res.reason ?? 'Operation blocked by the Hive5 sandbox.' } };
            },
          ],
        },
      ],
      ...(extra.guards ? extra.guards.hooks() : {}),
    },
    disallowedTools: planning ? [...PLANNING_INTERACTIVE_BUILTINS, ...WRITE_BUILTINS] : mode === 'read_only' ? [...INTERACTIVE_BUILTINS, ...WRITE_BUILTINS] : [...INTERACTIVE_BUILTINS],
    ...(extra.resume ? { resume: extra.resume } : {}),
    env: claudeEnv(ctx.configDir, options.env ?? {}),
    maxTurns: options.maxTurns ?? 60,
    abortController: extra.abortController,
    includePartialMessages: true,
    pathToClaudeCodeExecutable: deps.bin,
    settingSources: [],
    ...(extra.skillsPlugin ? { plugins: [{ type: 'local' as const, path: extra.skillsPlugin, skipMcpDiscovery: true }], skills: 'all' as const } : {}),
    stderr: (data: string) => ctx.log.debug({ stderr: data.slice(0, 2000) }, 'claude stderr'),
  };
}

export class ClaudeSession implements ProviderSession {
  readonly #ctx: ProviderUserContext;
  readonly #options: ProviderSessionOptions;
  readonly #deps: SessionDeps;
  #id: string | null;
  #current: { query: Query; abort: AbortController } | null = null;
  #closed = false;
  readonly #guards: GuardController | null;
  readonly #pending: GuardEvent[] = [];

  constructor(ctx: ProviderUserContext, options: ProviderSessionOptions, deps: SessionDeps) {
    this.#ctx = ctx;
    this.#options = options;
    this.#deps = deps;
    this.#id = options.resumeSessionId ?? null;
    const spec = parseGuardSpec(options.guards);
    this.#guards = spec ? new GuardController(spec, (e) => this.#pending.push(e)) : null;
  }

  #drainGuards(): AgentRunEvent[] {
    return this.#pending.splice(0, this.#pending.length);
  }

  get id(): string | null {
    return this.#id;
  }

  async *run(prompt: string, runOptions: { signal?: AbortSignal } = {}): AsyncIterable<AgentRunEvent> {
    if (this.#closed) throw new Error('The session was closed');
    if (this.#current) throw new Error('The previous turn is still running');
    const abort = new AbortController();
    const signals = [runOptions.signal, this.#ctx.signal].filter((s): s is AbortSignal => s !== undefined);
    const onAbort = () => abort.abort();
    for (const s of signals) {
      if (s.aborted) abort.abort();
      else s.addEventListener('abort', onAbort, { once: true });
    }
    const mapper = new SdkEventMapper({
      onRateLimit: (info: RateLimitInfo) => {
        const limits = this.#deps.gate.push(this.#ctx.userId, info);
        return limits ? { type: 'rate_limit', limits } : null;
      },
    });
    const toolContext = (): ToolCallContext => ({ ...this.#options.toolContext, signal: abort.signal });
    const skillsPlugin = await prepareSkillsPlugin(this.#options.cwd).catch((err: unknown) => {
      this.#ctx.log.warn({ err }, 'preparing skills plugin failed');
      return null;
    });
    this.#guards?.newPrompt();
    const options = buildQueryOptions(this.#ctx, this.#options, this.#deps, { abortController: abort, resume: this.#id, toolContext, skillsPlugin, guards: this.#guards });
    let status: RunStatus = 'running';
    yield { type: 'status', status: 'running' };
    try {
      const q = this.#deps.query({ prompt, options });
      this.#current = { query: q, abort };
      for await (const message of q as AsyncIterable<SDKMessage>) {
        for (const ev of this.#drainGuards()) yield ev;
        for (const ev of mapper.map(message)) yield ev;
        if (mapper.sessionId) this.#id = mapper.sessionId;
      }
      for (const ev of this.#drainGuards()) yield ev;
      status = abort.signal.aborted ? 'cancelled' : mapper.status === 'running' ? (mapper.error ? 'failed' : 'succeeded') : mapper.status;
    } catch (err) {
      if (abort.signal.aborted) status = 'cancelled';
      else {
        status = 'failed';
        const message = err instanceof Error ? err.message : String(err);
        this.#ctx.log.warn({ err }, 'claude query failed');
        yield { type: 'error', message: mapper.error ?? `Claude error: ${message}` };
      }
    } finally {
      for (const s of signals) s.removeEventListener('abort', onAbort);
      try {
        this.#current?.query.close();
      } catch {
      }
      this.#current = null;
    }
    if (mapper.sessionId) this.#id = mapper.sessionId;
    yield { type: 'done', result: mapper.result, status };
  }

  async interrupt(): Promise<void> {
    const cur = this.#current;
    if (!cur) return;
    try {
      await cur.query.interrupt();
    } catch {
    }
    cur.abort.abort();
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.interrupt();
  }
}
