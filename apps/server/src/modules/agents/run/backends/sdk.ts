import { join } from 'node:path';
import type { AgentRunEvent, Runner, RunnerExecution, RunnerJob, RunnerSink, RunStatus, TokenUsage } from '@hive/contracts';
import type { ProviderSession } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../../../sdk.ts';
import { HttpError, REPO_ROOT, sm } from '../../../../sdk.ts';
import { loadAppTools } from '../../apps.ts';
import { capabilitiesFor, executorPermissionMode } from '../../policy.ts';
import { buildSystemPrompt } from '../../prompt.ts';
import * as repo from '../../repo.ts';
import { materializeSkills, resolveSkills, SKILLS_BLOCKED_NOTE, skillsDirBlocked } from '../../skills.ts';
import { buildHiveTools } from '../../tools.ts';
import { runProjectLoader } from '../../tool-project.ts';
import { RUNNER_SERVER } from '../../types.ts';
import type { WorkspaceInfo } from '../../workspace.ts';
import { canvasTools, decisionTools, modulesOffIn, remoteAgentTools, statusAndQuestionTools } from '../tools.ts';
import {
  attachmentInput,
  EGRESS_DEFAULT_SDK,
  EGRESS_SDK_UNSUPPORTED,
  egressFor,
  noAccountError,
  recordNetwork,
  RunError,
  withSuffix,
  type BackendRun,
  type RunBackend,
  type RunBackendDeps,
} from './backend.ts';

export function agentSandbox(
  config: Pick<ModuleContext['config'], 'dataDir' | 'pluginsDir' | 'catalogDir' | 'secretsFile'>,
  workspace: Pick<WorkspaceInfo, 'cwd'>,
): { allowedRoots: string[]; deniedPaths: string[] } {
  return {
    allowedRoots: [workspace.cwd],
    deniedPaths: [config.dataDir, join(config.dataDir, 'users'), REPO_ROOT, config.pluginsDir, config.catalogDir, ...(config.secretsFile ? [config.secretsFile] : []), '/app', '/data'],
  };
}

export class ServerRunner implements Runner {
  readonly id = 'server';
  readonly kind = 'server' as const;
  readonly #session: ProviderSession;
  readonly #signal: AbortSignal;

  constructor(session: ProviderSession, signal: AbortSignal) {
    this.#session = session;
    this.#signal = signal;
  }

  isAvailable(): boolean {
    return true;
  }

  async start(job: Pick<RunnerJob, 'runId' | 'prompt'>, sink: RunnerSink): Promise<RunnerExecution> {
    const session = this.#session;
    const signal = this.#signal;
    void (async () => {
      let final: Extract<AgentRunEvent, { type: 'done' }> | null = null;
      let lastError: string | null = null;
      try {
        for await (const event of session.run(job.prompt, { signal })) {
          if (event.type === 'done') {
            final = event;
            continue;
          }
          if (event.type === 'status') continue;
          if (event.type === 'error') lastError = event.message;
          sink.event(event);
        }
        const status: RunStatus = signal.aborted ? 'cancelled' : (final?.status ?? (lastError ? 'failed' : 'succeeded'));
        sink.done({ status, result: final?.result ?? null, error: status === 'failed' ? (lastError ?? 'Starting the agent failed') : null, providerSessionId: session.id });
      } catch (err) {
        if (signal.aborted) sink.done({ status: 'cancelled', result: null, error: 'Cancelled' });
        else {
          const message = err instanceof Error ? err.message : String(err);
          sink.event({ type: 'error', message });
          sink.done({ status: 'failed', result: null, error: message });
        }
      }
    })();
    return {
      steer: async () => {
        throw new HttpError(409, 'not_steerable', sm('runServerDoesNotSupportSteering'));
      },
      interrupt: async () => {
        await session.interrupt().catch(() => {});
      },
    };
  }
}

async function openSession(d: RunBackendDeps, { live, agent, options, io }: BackendRun): Promise<{ session: ProviderSession; prompt: string }> {
  const { ctx, providers } = d;
  const { runId } = live;
  const { emit } = io;
  const workspace = await d.workspace(agent, options, { live, io });
  if (workspace.note) emit({ type: 'thinking', text: `Workspace: ${workspace.note}` });
  await repo.updateRun(ctx.db, runId, { cwd: workspace.cwd, branch: workspace.branch, repoId: workspace.repoId ?? null });
  d.setCwd(runId, workspace.cwd);
  await d.reviews?.beginRun(runId, workspace);
  const caps = capabilitiesFor(options.context.provenance, options.actingUserId);

  const { found, missing } = await resolveSkills(agent.skills, { orgId: agent.orgId, marketplace: ctx.services.optional('marketplace'), catalogDir: ctx.config.catalogDir, log: ctx.log });
  const skillsBlocked = await skillsDirBlocked((rel) => d.workspaces.trackedLink(workspace.cwd, rel)).catch(() => false);
  if (skillsBlocked && found.length) emit({ type: 'thinking', text: SKILLS_BLOCKED_NOTE });
  const skills = skillsBlocked ? [] : await materializeSkills(workspace.cwd, found);
  if (missing.length) emit({ type: 'thinking', text: `Unavailable skills: ${missing.join(', ')}` });

  const requestApproval = d.gates.approvalRequester(live, agent, io, live.executorUserId);

  const toolContextBase = { orgId: agent.orgId, actingUserId: options.actingUserId, agentId: agent.id, runId, ...(options.context.projectId ? { projectId: options.context.projectId } : {}) };
  const modulesOff = await modulesOffIn(ctx, agent.orgId);
  const hiveTools = buildHiveTools({
    services: ctx.services,
    log: ctx.log,
    agent,
    orgId: agent.orgId,
    actingUserId: options.actingUserId,
    runId,
    context: options.context,
    capabilities: caps,
    ...statusAndQuestionTools(ctx, agent, options, runId),
    ...(await decisionTools(ctx, runId)),
    modulesOff,
    runProject: runProjectLoader(ctx, runId, agent.orgId),
    requestApproval: (r) => requestApproval({ kind: 'request', title: r.title, detail: r.detail }),
  });
  const apps = await loadAppTools(ctx, { orgId: agent.orgId, apps: agent.apps });
  for (const u of apps.unavailable) emit({ type: 'thinking', text: `App ${u.slug} unavailable: ${u.reason}` });
  const tools = d.gates.planTools(live, agent, io, [...hiveTools, ...remoteAgentTools(ctx, agent.orgId, modulesOff), ...canvasTools(ctx, agent, options, caps, modulesOff), ...apps.tools]);
  const input = await attachmentInput(d, runId, options, workspace.cwd, false, emit);

  const systemPrompt = buildSystemPrompt(await d.promptInput(agent, options, workspace, skills, tools, runId));
  const resumeSessionId = live.resumeSessionId ?? (await d.resumeSession(agent, options, RUNNER_SERVER));
  const guards = await d.guards(agent, options);

  const plugin = await providers.plugin(agent.provider);
  const userCtx = providers.userContext(live.executorUserId, agent.provider, live.abort.signal);
  const session = await plugin.createSession(userCtx, {
    cwd: workspace.cwd,
    model: options.model ?? agent.model,
    systemPrompt,
    tools,
    toolContext: toolContextBase,
    permissionMode: d.gates.permissionMode(live, executorPermissionMode(agent.permissions, capabilitiesFor(options.context.provenance, options.actingUserId), Boolean(d.stopRules), agent.provider)),
    ...(live.planPhase === 'planning' ? { planMode: true, submitPlan: async (plan: string) => (await d.gates.submitPlan(live, agent, io, plan, 'exit_plan_mode')).message } : {}),
    ...(options.maxTurns ? { maxTurns: options.maxTurns } : {}),
    sandbox: agentSandbox(ctx.config, workspace),
    ...(workspace.env ? { env: workspace.env } : {}),
    requestApproval: async (r) => (await requestApproval({ kind: 'tool', title: r.title, detail: '', tool: r.tool, toolInput: r.input })).approved,
    ...(resumeSessionId ? { resumeSessionId } : {}),
    guards,
  });
  return { session, prompt: withSuffix(options.prompt, input?.promptSuffix) };
}

async function executeOnSdk(d: RunBackendDeps, run: BackendRun): Promise<void> {
  const { ctx, providers, approvals } = d;
  const { live, agent, options, io } = run;
  const { runId } = live;
  const { emit, setStatus } = io;

  let status: RunStatus = 'failed';
  let result: string | null = null;
  let error: string | null = null;
  let usage: TokenUsage | null = null;
  let session: ProviderSession | null = null;

  try {
    await setStatus('running');
    await repo.updateRun(ctx.db, runId, { runtime: 'sdk', sandbox: 'none' });
    const egress = await egressFor(d, agent, options);
    if (egress && !egress.byDefault) throw new RunError(EGRESS_SDK_UNSUPPORTED);
    if (egress) emit({ type: 'thinking', text: EGRESS_DEFAULT_SDK });
    await recordNetwork(d, runId, agent, options, false, emit);
    const account = await providers.serverStatus(live.executorUserId, agent.provider);
    if (!account.connected) throw new RunError(noAccountError(account, live, options, agent.provider));

    const opened = await openSession(d, run);
    session = opened.session;
    live.session = session;
    if (live.abort.signal.aborted) throw new RunError(live.cancelReason ?? 'Cancelled');

    const outcome = await new Promise<{ status: RunStatus; result: string | null; error: string | null }>((resolve, reject) => {
      new ServerRunner(opened.session, live.abort.signal)
        .start({ runId, prompt: opened.prompt } as RunnerJob, {
          event: (event) => {
            if (event.type === 'usage') usage = event.usage;
            emit(event);
          },
          done: (r) => resolve(r),
        })
        .catch(reject);
    });
    result = outcome.result;
    status = live.abort.signal.aborted ? 'cancelled' : outcome.status;
    error = status === 'cancelled' ? (live.cancelReason ?? 'Cancelled') : outcome.error;
    await repo.updateRun(ctx.db, runId, { providerSessionId: session.id });
  } catch (err) {
    if (live.abort.signal.aborted) {
      status = 'cancelled';
      error = live.cancelReason ?? 'Cancelled';
    } else {
      status = 'failed';
      error = err instanceof Error ? err.message : String(err);
      if (!(err instanceof RunError) && !(err instanceof HttpError) && !live.limitPausing) ctx.log.error({ err, runId }, 'agent run failed');
      if (!live.limitPausing) emit({ type: 'error', message: error });
    }
  } finally {
    await session?.close().catch(() => {});
    await approvals.cancelRun(runId).catch(() => {});
  }

  await d.finalize(live, agent, io, { status, result, error, usage }, options);
}

export function createSdkBackend(d: RunBackendDeps): RunBackend {
  return { execute: (run) => executeOnSdk(d, run) };
}
