import { isAbsolute, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { AgentPermissionMode, AgentRunEvent, ProviderLimits } from '@hive/contracts';
import type { ProviderSession, ProviderSessionOptions, ProviderUserContext, ToolCallContext, ToolDefinition } from '@hive/plugin-sdk';
import { appServerArgs, codexEnv } from './cli.ts';
import { CodexTurnMapper, fileChanges, toolCallOf } from './events.ts';
import { AppServerPeer, asRec, CodexExitedError, redact, type RpcNotification, type RpcServerRequest } from './rpc.ts';

type Rec = Record<string, unknown>;

export const HIVE_TOOLS_NAMESPACE = 'hive';
const CLIENT_INFO = { name: 'hive5', title: 'Hive5', version: '1.0.0' };
const STARTUP_TIMEOUT_MS = 60_000;
/** after turn/interrupt Codex should end the turn quickly; then the process is killed */
const INTERRUPT_GRACE_MS = 10_000;

/** Claude model ids are meaningless to Codex: such a run uses the account's default model. */
export function codexModel(model: string | undefined): string | null {
  if (!model || model === 'default') return null;
  if (/^(sonnet|opus|haiku|claude)/i.test(model)) return null;
  return model;
}

export interface PermissionPolicy {
  approvalPolicy: 'untrusted' | 'never';
  sandbox: 'read-only' | 'workspace-write';
  sandboxPolicy: Rec;
}

/**
 * Hive5 permission mode → Codex approval policy + sandbox (never wider than the mode):
 * - read_only: read-only sandbox, no network, never asks (writes fail);
 * - ask_first: writes only inside the workspace, no network, every command / file change that
 *   Codex does not consider safe is asked → a Hive5 approval card;
 * - full: writes inside the workspace with network; commands Codex does not consider safe are
 *   still sent to Hive5, which allows them at once unless they hit a stop rule (PLQ-434, D33).
 */
export function permissionPolicy(mode: AgentPermissionMode, cwd: string): PermissionPolicy {
  if (mode === 'read_only') return { approvalPolicy: 'never', sandbox: 'read-only', sandboxPolicy: { type: 'readOnly', networkAccess: false } };
  const workspace = (network: boolean) => ({ type: 'workspaceWrite', writableRoots: [cwd], networkAccess: network, excludeTmpdirEnvVar: false, excludeSlashTmp: false });
  if (mode === 'full') return { approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: workspace(true) };
  return { approvalPolicy: 'untrusted', sandbox: 'workspace-write', sandboxPolicy: workspace(false) };
}

/** Hive5 tools as Codex dynamic tools (one `hive` namespace). */
export function dynamicTools(tools: ToolDefinition[]): Rec[] {
  if (!tools.length) return [];
  return [
    {
      type: 'namespace',
      name: HIVE_TOOLS_NAMESPACE,
      description: 'Narzędzia Hive5: wiedza organizacji, pamięć, zadania, czat zespołu i akceptacje.',
      tools: tools.map((t) => {
        let schema: unknown;
        try {
          schema = z.toJSONSchema(t.inputSchema, { unrepresentable: 'any', io: 'input' });
        } catch {
          schema = { type: 'object' };
        }
        const obj = asRec(schema);
        if (obj['type'] !== 'object') schema = { type: 'object', properties: { input: obj }, required: ['input'] };
        return { type: 'function', name: t.name, description: t.description, inputSchema: schema };
      }),
    },
  ];
}

/** Polish title of an approval card (same wording as Claude's `describeToolCall`). */
export function approvalTitle(tool: string, input: Rec): string {
  switch (tool) {
    case 'Bash':
      return `Uruchomienie polecenia: ${String(input['command'] ?? '').slice(0, 300)}`;
    case 'Write':
    case 'Edit': {
      const files = Array.isArray(input['files']) ? (input['files'] as string[]) : [];
      const verb = tool === 'Write' ? 'Zapis' : 'Edycja';
      if (files.length <= 1) return `${verb} pliku ${files[0] ?? String(input['file_path'] ?? '')}`;
      return `${verb} plików: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` i ${files.length - 5} innych` : ''}`.slice(0, 300);
    }
    default: {
      const m = /^mcp__(.+?)__(.+)$/.exec(tool);
      return m ? `Narzędzie ${m[2]} (${m[1]})` : `Narzędzie ${tool}`;
    }
  }
}

function inside(path: string, root: string): boolean {
  const rel = relative(resolve(root), resolve(path));
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

/** paths of a file change Hive5's sandbox policy forbids (reported instead of asking a person) */
export function forbiddenPaths(paths: string[], sandbox: { allowedRoots: string[]; deniedPaths: string[] }, cwd: string): string[] {
  return paths.filter((p) => {
    const abs = isAbsolute(p) ? p : resolve(cwd, p);
    if (sandbox.deniedPaths.some((d) => inside(abs, d))) return true;
    return !sandbox.allowedRoots.some((r) => inside(abs, r));
  });
}

class EventQueue {
  readonly #items: AgentRunEvent[] = [];
  #wake: (() => void) | null = null;
  #ended = false;
  push(...events: AgentRunEvent[]): void {
    if (!events.length) return;
    this.#items.push(...events);
    this.#wake?.();
  }
  end(): void {
    this.#ended = true;
    this.#wake?.();
  }
  async *drain(): AsyncIterable<AgentRunEvent> {
    for (;;) {
      while (this.#items.length) yield this.#items.shift()!;
      if (this.#ended) return;
      await new Promise<void>((r) => (this.#wake = r));
      this.#wake = null;
    }
  }
}

export interface CodexSessionDeps {
  bin: string;
  /** merges a rate-limit snapshot of this user into the plugin's cache; returns the merged limits */
  pushRateLimits(userId: string, snapshot: unknown): ProviderLimits | null;
}

/**
 * One Codex thread driven through `codex app-server`. The process is started with the first turn
 * and kept for the following ones; `id` is the Codex thread id (resumable with `thread/resume`).
 */
export class CodexSession implements ProviderSession {
  readonly #ctx: ProviderUserContext;
  readonly #options: ProviderSessionOptions;
  readonly #deps: CodexSessionDeps;
  #peer: AppServerPeer | null = null;
  #threadId: string | null;
  #turn: { mapper: CodexTurnMapper; queue: EventQueue; abort: AbortController } | null = null;
  #closed = false;

  constructor(ctx: ProviderUserContext, options: ProviderSessionOptions, deps: CodexSessionDeps) {
    this.#ctx = ctx;
    this.#options = options;
    this.#deps = deps;
    this.#threadId = options.resumeSessionId ?? null;
  }

  get id(): string | null {
    return this.#threadId;
  }

  async #start(): Promise<AppServerPeer> {
    if (this.#peer?.alive) return this.#peer;
    const peer = new AppServerPeer(
      { bin: this.#deps.bin, args: appServerArgs(), cwd: this.#options.cwd, env: codexEnv(this.#ctx.configDir, this.#options.env ?? {}) },
      {
        onNotification: (n) => this.#onNotification(n),
        onRequest: (r) => this.#onRequest(r),
        onExit: () => {
          const t = this.#turn;
          if (t && !t.mapper.completed) {
            t.mapper.status = t.abort.signal.aborted ? 'cancelled' : 'failed';
            if (!t.abort.signal.aborted) t.queue.push({ type: 'error', message: peer.exitMessage() });
            t.queue.end();
          }
        },
      },
    );
    this.#peer = peer;
    await peer.request('initialize', { clientInfo: CLIENT_INFO, capabilities: { experimentalApi: true, requestAttestation: false } }, STARTUP_TIMEOUT_MS);
    peer.notify('initialized');
    const policy = permissionPolicy(this.#options.permissionMode, this.#options.cwd);
    const model = codexModel(this.#options.model);
    const common = {
      cwd: this.#options.cwd,
      approvalPolicy: policy.approvalPolicy,
      approvalsReviewer: 'user',
      sandbox: policy.sandbox,
      developerInstructions: this.#options.systemPrompt,
      ...(model ? { model } : {}),
      config: this.#threadConfig(),
    };
    const res = this.#threadId
      ? await peer.request('thread/resume', { threadId: this.#threadId, excludeTurns: true, ...common }, STARTUP_TIMEOUT_MS)
      : await peer.request('thread/start', { ...common, dynamicTools: dynamicTools(this.#options.tools), ephemeral: false }, STARTUP_TIMEOUT_MS);
    const id = asRec(asRec(res)['thread'])['id'];
    if (typeof id !== 'string' || !id) throw new Error('Codex nie zwrócił identyfikatora wątku');
    this.#threadId = id;
    return peer;
  }

  /** per-thread config overrides: external MCP servers (approval asked per tool call) */
  #threadConfig(): Rec {
    const config: Rec = {};
    for (const [name, spec] of Object.entries(this.#options.mcpServers ?? {})) {
      if (name === HIVE_TOOLS_NAMESPACE && this.#options.tools.length) continue;
      // PLQ-434: also in `full` — Hive5 decides (allows at once unless a stop rule matches); the Hive5 run MCP is approved up front
      const approval = this.#options.permissionMode === 'full' && name === HIVE_TOOLS_NAMESPACE ? 'approve' : 'prompt';
      config[`mcp_servers.${name}`] =
        spec.type === 'http'
          ? { url: spec.url, ...(spec.headers ? { http_headers: spec.headers } : {}), default_tools_approval_mode: approval }
          : { command: spec.command, args: spec.args ?? [], ...(spec.env ? { env: spec.env } : {}), default_tools_approval_mode: approval };
    }
    return config;
  }

  #onNotification(n: RpcNotification): void {
    const t = this.#turn;
    if (n.method === 'account/rateLimits/updated' && !t) {
      this.#deps.pushRateLimits(this.#ctx.userId, n.params['rateLimits']);
      return;
    }
    if (!t) return;
    t.queue.push(...t.mapper.map(n));
    if (t.mapper.completed) t.queue.end();
  }

  async #ask(tool: string, input: Rec): Promise<boolean> {
    if (this.#options.permissionMode === 'read_only' || !this.#options.requestApproval) return false;
    if (this.#turn?.abort.signal.aborted) return false;
    return this.#options.requestApproval({ tool, input, title: approvalTitle(tool, input) });
  }

  async #onRequest(r: RpcServerRequest): Promise<unknown> {
    const p = r.params;
    const item = this.#turn?.mapper.items.get(String(p['itemId'] ?? '')) ?? {};
    switch (r.method) {
      case 'item/commandExecution/requestApproval': {
        const input: Rec = { command: String(p['command'] ?? item['command'] ?? ''), cwd: String(p['cwd'] ?? item['cwd'] ?? this.#options.cwd) };
        if (typeof p['reason'] === 'string' && p['reason']) input['reason'] = p['reason'];
        return { decision: (await this.#ask('Bash', input)) ? 'accept' : 'decline' };
      }
      case 'item/fileChange/requestApproval': {
        const call = toolCallOf({ ...item, type: 'fileChange' }) ?? { name: 'Edit', input: {} };
        const paths = fileChanges(item).map((c) => c.path);
        if (this.#options.sandbox && forbiddenPaths(paths, this.#options.sandbox, this.#options.cwd).length) return { decision: 'decline' };
        if (typeof p['reason'] === 'string' && p['reason']) call.input['reason'] = p['reason'];
        return { decision: (await this.#ask(call.name, call.input)) ? 'accept' : 'decline' };
      }
      case 'mcpServer/elicitation/request': {
        const meta = asRec(p['_meta'] ?? p['meta']);
        if (meta['codex_approval_kind'] !== 'mcp_tool_call' || typeof meta['tool_name'] !== 'string') return { action: 'decline', content: null, _meta: null };
        const ok = await this.#ask(`mcp__${String(p['serverName'] ?? 'mcp')}__${meta['tool_name']}`, asRec(meta['tool_params']));
        return ok ? { action: 'accept', content: {}, _meta: null } : { action: 'decline', content: null, _meta: null };
      }
      case 'item/tool/call':
        return this.#callTool(p);
      case 'item/permissions/requestApproval':
        // extra sandbox permissions are never granted from a run (the agent's mode decides)
        return { permissions: {}, scope: 'turn' };
      case 'execCommandApproval':
      case 'applyPatchApproval':
        return { decision: 'denied' };
      default:
        throw new Error(`Hive5 nie obsługuje żądania ${r.method}`);
    }
  }

  async #callTool(p: Rec): Promise<unknown> {
    const fail = (text: string) => ({ contentItems: [{ type: 'inputText', text }], success: false });
    const name = String(p['tool'] ?? '');
    const def = this.#options.tools.find((t) => t.name === name);
    if (!def || (p['namespace'] != null && p['namespace'] !== HIVE_TOOLS_NAMESPACE)) return fail(`Nieznane narzędzie ${name}`);
    const args = asRec(p['arguments']);
    const mode = this.#options.permissionMode;
    if (!def.readOnly && mode === 'read_only') return fail('Ten agent działa w trybie tylko do odczytu — ta operacja jest niedozwolona.');
    if (!def.readOnly && mode === 'ask_first' && !(await this.#ask(`mcp__${HIVE_TOOLS_NAMESPACE}__${name}`, args))) {
      return fail('Użytkownik nie zgodził się na tę operację. Zaproponuj inne rozwiązanie albo zakończ.');
    }
    const isObject = def.inputSchema instanceof z.ZodObject;
    const parsed = def.inputSchema.safeParse(isObject ? args : args['input']);
    if (!parsed.success) return fail(`Niepoprawne argumenty narzędzia ${name}: ${parsed.error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')}`);
    const context: ToolCallContext = { ...this.#options.toolContext, ...(this.#turn ? { signal: this.#turn.abort.signal } : {}) };
    try {
      const out = await def.handler(parsed.data, context);
      const text = typeof out.content === 'string' ? out.content : JSON.stringify(out.content, null, 2);
      return { contentItems: [{ type: 'inputText', text }], success: !out.isError };
    } catch (err) {
      return fail(`Błąd narzędzia ${name}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async *run(prompt: string, runOptions: { signal?: AbortSignal } = {}): AsyncIterable<AgentRunEvent> {
    if (this.#closed) throw new Error('Sesja została zamknięta');
    if (this.#turn) throw new Error('Poprzednia tura jeszcze trwa');
    const abort = new AbortController();
    const signals = [runOptions.signal, this.#ctx.signal].filter((s): s is AbortSignal => s !== undefined);
    const onAbort = () => {
      abort.abort();
      void this.interrupt();
    };
    for (const s of signals) {
      if (s.aborted) abort.abort();
      else s.addEventListener('abort', onAbort, { once: true });
    }
    const mapper = new CodexTurnMapper({ onRateLimit: (snap) => this.#deps.pushRateLimits(this.#ctx.userId, snap) });
    const queue = new EventQueue();
    this.#turn = { mapper, queue, abort };
    yield { type: 'status', status: 'running' };
    try {
      if (abort.signal.aborted) throw new Error('Przerwano');
      const peer = await this.#start();
      const policy = permissionPolicy(this.#options.permissionMode, this.#options.cwd);
      const model = codexModel(this.#options.model);
      const started = await peer.request('turn/start', {
        threadId: this.#threadId,
        input: [{ type: 'text', text: prompt, text_elements: [] }],
        cwd: this.#options.cwd,
        approvalPolicy: policy.approvalPolicy,
        approvalsReviewer: 'user',
        sandboxPolicy: policy.sandboxPolicy,
        ...(model ? { model } : {}),
      });
      const turnId = asRec(asRec(started)['turn'])['id'];
      if (typeof turnId === 'string' && !mapper.turnId) mapper.turnId = turnId;
      if (abort.signal.aborted) void this.interrupt();
      for await (const ev of queue.drain()) yield ev;
    } catch (err) {
      if (abort.signal.aborted) mapper.status = 'cancelled';
      else {
        mapper.status = 'failed';
        const message = err instanceof CodexExitedError ? err.message : `Błąd Codex: ${redact(err instanceof Error ? err.message : String(err))}`;
        this.#ctx.log.warn({ err: message }, 'codex turn failed');
        yield { type: 'error', message };
      }
    } finally {
      for (const s of signals) s.removeEventListener('abort', onAbort);
      this.#turn = null;
    }
    const status = abort.signal.aborted && mapper.status !== 'succeeded' ? 'cancelled' : mapper.status === 'running' ? 'failed' : mapper.status;
    yield { type: 'done', result: mapper.result, status };
  }

  async interrupt(): Promise<void> {
    const t = this.#turn;
    const peer = this.#peer;
    if (!t || !peer?.alive) return;
    t.abort.abort();
    if (this.#threadId && t.mapper.turnId) {
      await peer.request('turn/interrupt', { threadId: this.#threadId, turnId: t.mapper.turnId }, 5_000).catch(() => {});
    }
    const timer = setTimeout(() => {
      if (this.#turn === t) void peer.kill();
    }, INTERRUPT_GRACE_MS);
    timer.unref?.();
  }

  async close(): Promise<void> {
    this.#closed = true;
    await this.interrupt();
    await this.#peer?.kill();
    this.#peer = null;
  }
}
