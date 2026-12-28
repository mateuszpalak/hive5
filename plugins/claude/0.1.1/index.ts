import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import type { ProviderAccountStatus, ProviderLimits, ProviderLimitWindow } from '@hive/contracts';
import { defineProviderPlugin, type PluginHost, type ProviderPlugin, type ProviderUserContext } from '@hive/plugin-sdk';
import { loadAgentSdk, type AgentSdk } from './agent-sdk.ts';
import { claudeEnv, requireClaudeBinary } from './cli.ts';
import { readAccountStatus, removeCredentials } from './credentials.ts';
import { normalizeUsage, UsageGate } from './limits.ts';
import { ClaudeLoginManager, LoginError, type LoginLauncher } from './login.ts';
import { ClaudeSession, type QueryFn } from './session.ts';

const execFileAsync = promisify(execFile);

export const CLAUDE_MODELS = [
  { id: 'sonnet', label: 'Claude Sonnet (recommended)' },
  { id: 'opus', label: 'Claude Opus' },
  { id: 'haiku', label: 'Claude Haiku (fast)' },
];

export interface ClaudeProviderDeps {
  agentSdk?: () => Promise<AgentSdk>;
  launcher?: LoginLauncher;
  bin?: () => string;
  readUsage?: (ctx: ProviderUserContext, bin: string) => Promise<ProviderLimitWindow[]>;
  loginTimeouts?: { promptTimeoutMs?: number; exitTimeoutMs?: number; loginTtlMs?: number };
  loginEnv?: Record<string, string>;
  now?: () => number;
}

function idleInput(signal: AbortSignal): AsyncIterable<never> {
  const ended = new Promise<IteratorResult<never>>((resolve) => {
    const done = () => resolve({ done: true, value: undefined });
    if (signal.aborted) done();
    else signal.addEventListener('abort', done, { once: true });
  });
  return { [Symbol.asyncIterator]: () => ({ next: () => ended }) };
}

export function sdkUsageReader(query: QueryFn, timeoutMs = 30_000) {
  return async (ctx: ProviderUserContext, bin: string): Promise<ProviderLimitWindow[]> => {
    const abort = new AbortController();
    const q = query({
      prompt: idleInput(abort.signal),
      options: {
        cwd: ctx.configDir,
        env: claudeEnv(ctx.configDir),
        pathToClaudeCodeExecutable: bin,
        settingSources: [],
        persistSession: false,
        abortController: abort,
      },
    });
    let timer: NodeJS.Timeout | undefined;
    try {
      const usage = await Promise.race([
        q.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Reading the Claude limits timed out')), timeoutMs);
        }),
      ]);
      if (usage.rate_limits_available && !usage.rate_limits) throw new Error('Claude returned no information about the plan limits');
      return normalizeUsage(usage);
    } finally {
      clearTimeout(timer);
      abort.abort();
      try {
        q.close();
      } catch {
      }
    }
  };
}

export function createClaudeProvider(host: PluginHost, deps: ClaudeProviderDeps = {}): ProviderPlugin {
  const bin = deps.bin ?? (() => requireClaudeBinary());
  const agentSdk = deps.agentSdk ?? (() => loadAgentSdk());
  const gate = new UsageGate(deps.now ? { now: deps.now } : {});
  const readUsage = deps.readUsage ?? (async (ctx: ProviderUserContext, claudeBin: string) => sdkUsageReader((await agentSdk()).query)(ctx, claudeBin));
  const logins = new ClaudeLoginManager({
    bin,
    log: host.log,
    ...(deps.launcher ? { launcher: deps.launcher } : {}),
    ...(deps.loginEnv ? { env: deps.loginEnv } : {}),
    ...deps.loginTimeouts,
  });

  async function status(ctx: ProviderUserContext): Promise<ProviderAccountStatus> {
    const s = await readAccountStatus(ctx.configDir);
    return logins.isPending(ctx.userId) ? { ...s, pendingLogin: true } : s;
  }

  return {
    id: 'claude',
    name: 'Claude',
    models: CLAUDE_MODELS,
    login: {
      async start(ctx) {
        await mkdir(ctx.configDir, { recursive: true, mode: 0o700 });
        gate.reset(ctx.userId);
        return logins.start(ctx.userId, ctx.configDir);
      },
      async complete(ctx, input) {
        await logins.complete(ctx.userId, input.loginId, input.code);
        gate.reset(ctx.userId);
        const s = await status(ctx);
        if (!s.connected) throw new LoginError('not_saved', s.error ?? 'Claude did not save the login. Try again.');
        return s;
      },
    },
    status,
    async logout(ctx) {
      await logins.cancel(ctx.userId);
      try {
        await execFileAsync(bin(), ['auth', 'logout'], { env: claudeEnv(ctx.configDir), cwd: ctx.configDir, timeout: 30_000 });
      } catch (err) {
        ctx.log.warn({ err }, 'claude auth logout failed; removing credentials file');
      }
      await removeCredentials(ctx.configDir);
      gate.reset(ctx.userId);
    },
    async limits(ctx, options): Promise<ProviderLimits> {
      const s = await readAccountStatus(ctx.configDir);
      if (!s.connected) return { provider: 'claude', windows: [], fetchedAt: new Date().toISOString(), stale: false };
      return gate.get(ctx.userId, () => readUsage(ctx, bin()), options?.force ? { force: true } : {});
    },
    pushLimits(ctx, limits) {
      gate.set(ctx.userId, limits);
    },
    async createSession(ctx, options) {
      const claudeBin = bin();
      const { query, createSdkMcpServer } = await agentSdk();
      return new ClaudeSession(ctx, options, { bin: claudeBin, gate, query, createSdkMcpServer });
    },
    async dispose() {
      await logins.dispose();
    },
  };
}

export default defineProviderPlugin((host) => createClaudeProvider(host));
