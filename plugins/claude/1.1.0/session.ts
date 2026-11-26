import { createSdkMcpServer, type CanUseTool, type McpServerConfig, type Options, type Query, type SdkMcpToolDefinition, type SDKMessage, type SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import type { AgentRunEvent, RunStatus } from '@hive/contracts';
import type { McpServerSpec, ProviderSession, ProviderSessionOptions, ProviderUserContext, ToolCallContext, ToolDefinition, ToolResult } from '@hive/plugin-sdk';
import { claudeEnv } from './cli.ts';
import type { RateLimitInfo, UsageGate } from './limits.ts';
import { decidePermission, describeToolCall, INTERACTIVE_BUILTINS, mcpToolName, WRITE_BUILTINS } from './permissions.ts';
import { SandboxGuard } from './sandbox.ts';
import { SdkEventMapper } from './sdk-events.ts';

export const HIVE_MCP_SERVER = 'hive';

export type QueryFn = (params: { prompt: string | AsyncIterable<SDKUserMessage>; options?: Options }) => Query;

export interface SessionDeps {
  bin: string;
  gate: UsageGate;
  query: QueryFn;
}

/** Convert a provider-neutral tool result into an MCP CallToolResult. */
export function toCallToolResult(result: ToolResult): { content: { type: 'text'; text: string }[]; isError?: boolean } {
  const text = typeof result.content === 'string' ? result.content : JSON.stringify(result.content, null, 2);
  return { content: [{ type: 'text', text }], ...(result.isError ? { isError: true } : {}) };
}

/** Wrap a Hive ToolDefinition as an in-process SDK MCP tool. Non-object schemas are wrapped in `{ input }`. */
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
        return toCallToolResult({ content: `Niepoprawne argumenty narzędzia ${def.name}: ${issues}`, isError: true });
      }
      try {
        return toCallToolResult(await def.handler(parsed.data, context()));
      } catch (err) {
        return toCallToolResult({ content: `Błąd narzędzia ${def.name}: ${err instanceof Error ? err.message : String(err)}`, isError: true });
      }
    },
  };
}

function toSdkMcp(spec: McpServerSpec): McpServerConfig {
  return spec.type === 'http'
    ? { type: 'http', url: spec.url, ...(spec.headers ? { headers: spec.headers } : {}) }
    : { type: 'stdio', command: spec.command, ...(spec.args ? { args: spec.args } : {}), ...(spec.env ? { env: spec.env } : {}) };
}

/** Build the SDK options for one turn (exported for tests). */
export function buildQueryOptions(
  ctx: ProviderUserContext,
  options: ProviderSessionOptions,
  deps: Pick<SessionDeps, 'bin'>,
  extra: { abortController: AbortController; resume: string | null; toolContext: () => ToolCallContext },
): Options {
  const readOnlyTools = new Set(options.tools.filter((t) => t.readOnly).map((t) => mcpToolName(HIVE_MCP_SERVER, t.name)));
  const guard = new SandboxGuard(options.sandbox ?? { allowedRoots: [options.cwd], deniedPaths: [] });
  const canUseTool: CanUseTool = async (toolName, input, { signal }) => {
    const fs = guard.checkTool(toolName, input);
    if (!fs.ok) return { behavior: 'deny', message: fs.reason ?? 'Operacja zablokowana przez sandbox Hive.' };
    const decision = decidePermission(options.permissionMode, toolName, readOnlyTools);
    if (decision === 'allow') return { behavior: 'allow', updatedInput: input };
    if (decision === 'deny') {
      return {
        behavior: 'deny',
        message: INTERACTIVE_BUILTINS.includes(toolName)
          ? 'To narzędzie nie jest dostępne w Hive — zapytaj użytkownika w odpowiedzi albo narzędziem request_approval.'
          : 'Ten agent działa w trybie tylko do odczytu — ta operacja jest niedozwolona.',
      };
    }
    if (!options.requestApproval) return { behavior: 'deny', message: 'Operacja wymaga akceptacji człowieka, a ten przebieg jej nie obsługuje.' };
    const approved = await options.requestApproval({ tool: toolName, input, title: describeToolCall(toolName, input) });
    if (signal.aborted) return { behavior: 'deny', message: 'Przerwano.', interrupt: true };
    return approved ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: 'Użytkownik nie zgodził się na tę operację. Zaproponuj inne rozwiązanie albo zakończ.' };
  };

  const mcpServers: Record<string, McpServerConfig> = {};
  for (const [name, spec] of Object.entries(options.mcpServers ?? {})) mcpServers[name] = toSdkMcp(spec);
  if (options.tools.length) {
    mcpServers[HIVE_MCP_SERVER] = createSdkMcpServer({
      name: HIVE_MCP_SERVER,
      version: '1.0.0',
      instructions: 'Narzędzia Hive: wiedza organizacji, pamięć, zadania, czat zespołu i akceptacje.',
      tools: options.tools.map((t) => toSdkTool(t, extra.toolContext)),
      alwaysLoad: true,
    });
  }

  return {
    cwd: options.cwd,
    ...(options.model ? { model: options.model } : {}),
    systemPrompt: { type: 'preset', preset: 'claude_code', append: options.systemPrompt },
    mcpServers,
    permissionMode: 'default',
    canUseTool,
    // runs before permission rules (incl. allow rules from a repository's .claude/settings.json)
    hooks: {
      PreToolUse: [
        {
          hooks: [
            async (hookInput) => {
              if (hookInput.hook_event_name !== 'PreToolUse') return {};
              const res = guard.checkTool(hookInput.tool_name, hookInput.tool_input);
              if (res.ok) return {};
              return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: res.reason ?? 'Operacja zablokowana przez sandbox Hive.' } };
            },
          ],
        },
      ],
    },
    disallowedTools: options.permissionMode === 'read_only' ? [...INTERACTIVE_BUILTINS, ...WRITE_BUILTINS] : [...INTERACTIVE_BUILTINS],
    ...(extra.resume ? { resume: extra.resume } : {}),
    env: claudeEnv(ctx.configDir, options.env ?? {}),
    maxTurns: options.maxTurns ?? 60,
    abortController: extra.abortController,
    includePartialMessages: true,
    pathToClaudeCodeExecutable: deps.bin,
    settingSources: ['project'],
    skills: 'all',
    stderr: (data: string) => ctx.log.debug({ stderr: data.slice(0, 2000) }, 'claude stderr'),
  };
}

/** A conversation with Claude; each `run()` is one turn, resumed from the previous session id. */
export class ClaudeSession implements ProviderSession {
  readonly #ctx: ProviderUserContext;
  readonly #options: ProviderSessionOptions;
  readonly #deps: SessionDeps;
  #id: string | null;
  #current: { query: Query; abort: AbortController } | null = null;
  #closed = false;

  constructor(ctx: ProviderUserContext, options: ProviderSessionOptions, deps: SessionDeps) {
    this.#ctx = ctx;
    this.#options = options;
    this.#deps = deps;
    this.#id = options.resumeSessionId ?? null;
  }

  get id(): string | null {
    return this.#id;
  }

  async *run(prompt: string, runOptions: { signal?: AbortSignal } = {}): AsyncIterable<AgentRunEvent> {
    if (this.#closed) throw new Error('Sesja została zamknięta');
    if (this.#current) throw new Error('Poprzednia tura jeszcze trwa');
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
    const options = buildQueryOptions(this.#ctx, this.#options, this.#deps, { abortController: abort, resume: this.#id, toolContext });
    let status: RunStatus = 'running';
    yield { type: 'status', status: 'running' };
    try {
      const q = this.#deps.query({ prompt, options });
      this.#current = { query: q, abort };
      for await (const message of q as AsyncIterable<SDKMessage>) {
        for (const ev of mapper.map(message)) yield ev;
        if (mapper.sessionId) this.#id = mapper.sessionId;
      }
      status = abort.signal.aborted ? 'cancelled' : mapper.status === 'running' ? (mapper.error ? 'failed' : 'succeeded') : mapper.status;
    } catch (err) {
      if (abort.signal.aborted) status = 'cancelled';
      else {
        status = 'failed';
        const message = err instanceof Error ? err.message : String(err);
        this.#ctx.log.warn({ err }, 'claude query failed');
        yield { type: 'error', message: mapper.error ?? `Błąd Claude: ${message}` };
      }
    } finally {
      for (const s of signals) s.removeEventListener('abort', onAbort);
      try {
        this.#current?.query.close();
      } catch {
        /* already closed */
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
      /* fall through to abort */
    }
    cur.abort.abort();
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.interrupt();
  }
}
