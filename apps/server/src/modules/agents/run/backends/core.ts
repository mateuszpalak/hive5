import { chmod, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { agentRunSandbox, CORE_LABELS, withoutMcpOrigins, type EgressNetworkPolicy, type Id, type RunInput, type RunStatus, type TokenUsage } from '@hive/contracts';
import type { CoreApproval, CoreIsolationOptions, Hive5CoreClient } from '@hive/hive5-core-client';
import { HttpError, sm } from '../../../../sdk.ts';
import type { ApprovalOutcome } from '../../approvals.ts';
import { SERVER_SOURCE, type CoreRunHandlers } from '../../core-bridge.ts';
import { capabilitiesFor, executorPermissionMode } from '../../policy.ts';
import { buildSystemPrompt } from '../../prompt.ts';
import * as repo from '../../repo.ts';
import { runMcpUrls } from '../../run-mcp.ts';
import type { LiveRun, RunIO } from '../../runner.ts';
import { activeCoreRuns, pendingExternalApprovals, type CoreRunRow } from '../../runtime-repo.ts';
import { coreIsolation, HIVE_MCP_SERVER, readOnlyToolNames, sessionEnv } from '../../sandbox-policy.ts';
import { materializeSkills, prepareSkillsPlugin, resolveSkills, SKILLS_BLOCKED_NOTE, skillsDirBlocked } from '../../skills.ts';
import { RUNNER_SERVER, type AgentDetails } from '../../types.ts';
import type { WorkspaceInfo } from '../../workspace.ts';
import type { BuiltRunTools } from '../tools.ts';
import {
  attachmentInput,
  CORE_UNAVAILABLE,
  EGRESS_CORE_TOO_OLD,
  EGRESS_DEFAULT_CORE_OLD,
  egressFor,
  egressNote,
  noAccountError,
  recordNetwork,
  RunError,
  withSuffix,
  type BackendRun,
  type RunBackendDeps,
} from './backend.ts';

interface CoreSessionInput {
  workspace: WorkspaceInfo;
  set: BuiltRunTools;
  skillsPlugin: string | null;
  input: RunInput | null;
  systemPrompt: string;
  resumeSessionId: string | null;
  guards: Awaited<ReturnType<RunBackendDeps['guards']>>;
}

async function prepareCoreSession(d: RunBackendDeps, { live, agent, options, io }: BackendRun): Promise<CoreSessionInput> {
  const { ctx } = d;
  const { runId } = live;
  const workspace = await d.workspace(agent, options, { perUser: true, live, io });
  if (workspace.note) io.emit({ type: 'thinking', text: `Workspace: ${workspace.note}` });
  await repo.updateRun(ctx.db, runId, { cwd: workspace.cwd, branch: workspace.branch, repoId: workspace.repoId ?? null });
  d.setCwd(runId, workspace.cwd);
  await d.reviews?.beginRun(runId, workspace);
  const stripped = await d.workspaces.neutralizeClaudeSettings(workspace.cwd);
  if (stripped.length) io.emit({ type: 'thinking', text: `Skipped the Claude Code settings from the repository: ${stripped.join(', ')}` });

  const { found, missing } = await resolveSkills(agent.skills, { orgId: agent.orgId, marketplace: ctx.services.optional('marketplace'), catalogDir: ctx.config.catalogDir, log: ctx.log });
  const skillsBlocked = await skillsDirBlocked((rel) => d.workspaces.trackedLink(workspace.cwd, rel)).catch(() => false);
  if (skillsBlocked && found.length) io.emit({ type: 'thinking', text: SKILLS_BLOCKED_NOTE });
  const skills = skillsBlocked ? [] : await materializeSkills(workspace.cwd, found);
  if (missing.length) io.emit({ type: 'thinking', text: `Unavailable skills: ${missing.join(', ')}` });

  const set = await d.tools.build(live, agent, io, { actingUserId: options.actingUserId, context: options.context });
  for (const u of set.unavailable) io.emit({ type: 'thinking', text: `App ${u.slug} unavailable: ${u.reason}` });
  d.tools.remember(runId, set);

  const skillsPlugin = await prepareSkillsPlugin(workspace.cwd).catch((err: unknown) => {
    ctx.log.warn({ err, runId }, 'preparing the skills plugin failed');
    return null;
  });
  const input = await attachmentInput(d, runId, options, workspace.cwd, true, io.emit);
  const skillHints = skills.map((sk, i) => ({ name: sk.name, description: `${sk.description} (instructions: .claude/skills/${found[i]?.slug ?? sk.name}/SKILL.md)` }));
  const systemPrompt = buildSystemPrompt(await d.promptInput(agent, options, workspace, skillHints, set.tools, live.runId));
  const resumeSessionId = live.resumeSessionId ?? (await d.resumeSession(agent, options, RUNNER_SERVER));
  const guards = await d.guards(agent, options);
  return { workspace, set, skillsPlugin, input, systemPrompt, resumeSessionId, guards };
}

async function coreNetwork(d: RunBackendDeps, { live, agent, options, io }: BackendRun, client: Hive5CoreClient): Promise<CoreIsolationOptions> {
  const { ctx } = d;
  const caps = client.contract?.capabilities;
  const egress = await egressFor(d, agent, options, [runMcpUrls(ctx).local]);
  let network: EgressNetworkPolicy | null = egress?.network ?? null;
  if (egress && (!caps?.has('egress-proxy') || !caps.has('egress-mcp'))) {
    if (egress.byDefault) {
      network = null;
      io.emit({ type: 'thinking', text: EGRESS_DEFAULT_CORE_OLD });
    } else if (!caps?.has('egress-proxy')) {
      throw new RunError(EGRESS_CORE_TOO_OLD);
    } else {
      network = withoutMcpOrigins(egress.network);
    }
  }
  if (network) io.emit({ type: 'thinking', text: egressNote(network) });
  await recordNetwork(d, live.runId, agent, options, network !== null, io.emit);
  return coreIsolation(live.executorUserId, ctx.settings.coreIsolation, [], network ?? true);
}

function coreExecution(d: RunBackendDeps, runId: Id, client: Hive5CoreClient, notStarted: 'agentSessionNotStartedYet' | 'agentSessionNotAvailable'): NonNullable<LiveRun['execution']> {
  return {
    steer: async (text) => {
      const sid = d.coreRuns.get(runId)?.sessionId;
      if (!sid) throw new HttpError(409, 'not_steerable', sm(notStarted));
      await client.send({ sessionId: sid, text, mode: 'steer' });
    },
    interrupt: async (reason) => {
      const sid = d.coreRuns.get(runId)?.sessionId;
      if (sid) await client.interrupt(sid, reason);
    },
  };
}

async function startCoreSession(d: RunBackendDeps, run: BackendRun, client: Hive5CoreClient, prepared: CoreSessionInput, isolation: CoreIsolationOptions, token: string, codex: boolean) {
  const { ctx, providers } = d;
  const { live, agent, options } = run;
  const { runId } = live;
  const { workspace, set, skillsPlugin, input, systemPrompt, resumeSessionId, guards } = prepared;
  const configDir = providers.configDir(live.executorUserId, agent.provider);
  await mkdir(configDir, { recursive: true, mode: 0o700 });
  await chmod(dirname(configDir), 0o711).catch(() => {});

  d.coreRuns.set(runId, { sessionId: null, client });
  bindCore(d, live, agent, run.io, live.executorUserId, client, { sessionId: null, lastSeq: 0 });
  live.execution = coreExecution(d, runId, client, 'agentSessionNotStartedYet');
  const { session } = await client.startSession({
    kind: 'agent',
    name: `${agent.name}`.slice(0, 80),
    cwd: workspace.cwd,
    idempotencyKey: live.executionKey ?? runId,
    labels: {
      [CORE_LABELS.runId]: runId,
      [CORE_LABELS.agentId]: agent.id,
      [CORE_LABELS.orgId]: agent.orgId,
      [CORE_LABELS.userId]: live.executorUserId,
      [CORE_LABELS.source]: SERVER_SOURCE,
    },
    env: sessionEnv(workspace.env),
    isolation,
    agent: {
      prompt: withSuffix(options.prompt, input?.promptSuffix),
      ...(input?.images.length ? { attachments: input.images.map((im) => ({ name: im.name, mimeType: im.mediaType, dataBase64: im.dataBase64 })) } : {}),
      systemPrompt,
      systemPromptMode: 'append',
      ...(codex ? { provider: 'codex' as const, codexHome: configDir } : {}),
      ...((options.model ?? agent.model) ? { model: (options.model ?? agent.model)! } : {}),
      permissionMode: d.gates.permissionMode(live, executorPermissionMode(agent.permissions, capabilitiesFor(options.context.provenance, options.actingUserId), Boolean(d.stopRules), agent.provider)),
      allowedTools: readOnlyToolNames(set.tools),
      mcpServers: { [HIVE_MCP_SERVER]: { type: 'http', url: runMcpUrls(ctx).local, headers: { Authorization: `Bearer ${token}` } } },
      ...(resumeSessionId ? { resume: resumeSessionId } : {}),
      maxTurns: options.maxTurns ?? 60,
      ...(codex ? {} : { claudeConfigDir: configDir }),
      idleTimeoutSec: 0,
      settingSources: [],
      ...(skillsPlugin ? { pluginDirs: [skillsPlugin] } : {}),
      guards,
    },
  });
  return session;
}

async function executeOnCore(d: RunBackendDeps, run: BackendRun): Promise<void> {
  const { ctx, providers } = d;
  const core = d.core!;
  const { live, agent, options, io, client } = run;
  const { runId } = live;
  try {
    await io.setStatus('running');
    await repo.updateRun(ctx.db, runId, { runtime: 'core' });
    if (!client) throw new RunError(CORE_UNAVAILABLE);
    const codex = agent.provider === 'codex';
    if (agent.provider !== 'claude' && !codex) throw new RunError(`Hive5 Core does not support the provider "${agent.provider}".`);
    const account = await providers.serverStatus(live.executorUserId, agent.provider);
    if (!account.connected) throw new RunError(noAccountError(account, live, options, agent.provider));

    const prepared = await prepareCoreSession(d, run);
    const tokens = d.tokens;
    if (!tokens) throw new Error('run tokens unavailable');
    const token = await tokens.issue(runId);
    const isolation = await coreNetwork(d, run, client);
    const session = await startCoreSession(d, run, client, prepared, isolation, token.token, codex);
    const entry = d.coreRuns.get(runId);
    if (entry) entry.sessionId = session.id;
    core.setSession(runId, session.id);
    await repo.updateRun(ctx.db, runId, { coreSessionId: session.id, sandbox: agentRunSandbox(session.isolation.sandbox) ?? 'none' });
    if (session.isolation.uid === null) ctx.log.info({ runId, sessionId: session.id }, 'hive5-core session runs without a separate system user (isolation unavailable)');
    if (live.abort.signal.aborted) await client.interrupt(session.id, live.cancelReason ?? 'Cancelled').catch(() => {});
  } catch (err) {
    d.coreRuns.delete(runId);
    core.unbind(runId);
    live.execution = null;
    const cancelled = live.abort.signal.aborted;
    const error = cancelled ? (live.cancelReason ?? 'Cancelled') : err instanceof Error ? err.message : String(err);
    if (!cancelled) {
      if (!(err instanceof RunError) && !(err instanceof HttpError)) ctx.log.error({ err, runId }, 'hive5-core run failed to start');
      io.emit({ type: 'error', message: error });
    }
    await d.approvals.cancelRun(runId).catch(() => {});
    await d.finalize(live, agent, io, { status: cancelled ? 'cancelled' : 'failed', result: null, error, usage: null }, options);
  }
}

function answerCore(d: RunBackendDeps, runId: Id, client: Hive5CoreClient) {
  return async (requestId: string, outcome: ApprovalOutcome) => {
    const sessionId = d.coreRuns.get(runId)?.sessionId;
    if (!sessionId || outcome.status === 'cancelled') return;
    await client
      .approve({
        sessionId,
        requestId,
        decision: outcome.approved ? 'allow' : 'deny',
        ...(outcome.approved
          ? {}
          : { message: outcome.agentMessage ?? (outcome.comment ? `The user refused: ${outcome.comment}` : 'The user did not allow this operation. Propose another solution or finish.') }),
        ...(outcome.decidedBy ? { decidedBy: `user:${outcome.decidedBy}` } : {}),
      })
      .catch((err: unknown) => d.ctx.log.warn({ err, runId, requestId }, 'sending approval decision to hive5-core failed'));
  };
}

async function relayCoreApproval(
  d: RunBackendDeps,
  live: LiveRun,
  agent: AgentDetails,
  io: RunIO,
  a: CoreApproval,
  asked: Map<string, Id>,
  requestApproval: ReturnType<RunBackendDeps['gates']['approvalRequester']>,
  answer: ReturnType<typeof answerCore>,
): Promise<void> {
  const { ctx, approvals } = d;
  const { runId } = live;
  const [existing] = await ctx.db<{ id: Id; status: string; comment: string | null; decidedBy: Id | null }[]>`
    SELECT id, status, comment, decided_by FROM agent_approvals WHERE run_id = ${runId} AND external_id = ${a.requestId} ORDER BY created_at DESC LIMIT 1`;
  if (existing && existing.status !== 'pending') {
    if (existing.status !== 'cancelled')
      await answer(a.requestId, { approved: existing.status === 'approved', status: existing.status as ApprovalOutcome['status'], comment: existing.comment, decidedBy: existing.decidedBy });
    return;
  }
  let outcome: ApprovalOutcome;
  if (existing) {
    asked.set(a.requestId, existing.id);
    const row = await repo.getApproval(ctx.db, existing.id);
    if (!row) return;
    live.blocked += 1;
    try {
      if (live.status !== 'blocked') await io.setStatus('blocked');
      const refuse = await d.gates.refusal(live, agent, io, { kind: row.kind, stopRule: Boolean(row.stopRule), askedAt: new Date(row.createdAt).getTime() });
      outcome = await approvals.adopt(row, { signal: live.abort.signal, refuse });
    } finally {
      live.blocked -= 1;
      if (live.blocked === 0 && !live.abort.signal.aborted && !live.finished) await io.setStatus('running');
    }
  } else {
    outcome = await requestApproval({ kind: 'tool', title: a.title, detail: a.detail ?? '', tool: a.tool, toolInput: a.input, externalId: a.requestId });
  }
  await answer(a.requestId, outcome);
}

function bindCore(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id, client: Hive5CoreClient, input: { sessionId: string | null; lastSeq: number }): CoreRunHandlers {
  const { ctx, approvals } = d;
  const core = d.core!;
  const { runId } = live;
  const requestApproval = d.gates.approvalRequester(live, agent, io, actingUserId);
  const asked = new Map<string, Id>();
  const answer = answerCore(d, runId, client);
  let usage: TokenUsage | null = null;

  const handlers: CoreRunHandlers = {
    event: (event) => {
      if (event.type === 'usage') usage = event.usage;
      io.emit(event);
    },
    approval: (a: CoreApproval) => {
      if (asked.has(a.requestId)) return;
      asked.set(a.requestId, '');
      void relayCoreApproval(d, live, agent, io, a, asked, requestApproval, answer).catch((err: unknown) => ctx.log.error({ err, runId }, 'hive5-core approval failed'));
    },
    approvalResolved: (requestId, decision) => {
      if (decision !== 'cancelled') return;
      void (async () => {
        const rows = await ctx.db<{ id: Id }[]>`SELECT id FROM agent_approvals WHERE run_id = ${runId} AND external_id = ${requestId} AND status = 'pending'`;
        for (const r of rows) await approvals.cancel(r.id);
      })().catch(() => {});
    },
    done: (outcome) => {
      live.execution = null;
      const status: RunStatus = live.abort.signal.aborted && outcome.status !== 'succeeded' ? 'cancelled' : outcome.status;
      void (async () => {
        await approvals.cancelRun(runId).catch(() => {});
        if (outcome.claudeSessionId) await repo.updateRun(ctx.db, runId, { providerSessionId: outcome.claudeSessionId });
        if (status === 'failed' && outcome.error && !live.limitPausing) io.emit({ type: 'error', message: outcome.error });
        await d.finalize(
          live,
          agent,
          io,
          {
            status,
            result: outcome.result,
            error: status === 'cancelled' ? (live.cancelReason ?? outcome.error ?? 'Cancelled') : status === 'failed' ? (outcome.error ?? 'Starting the agent failed') : null,
            usage: outcome.usage ?? usage,
            ...(outcome.claudeSessionId ? { providerSessionId: outcome.claudeSessionId } : {}),
            ...(outcome.interrupted ? { interrupted: outcome.interrupted } : {}),
          },
          { actingUserId, context: (await repo.getRun(ctx.db, runId))?.context ?? {} },
        );
      })().catch((err: unknown) => ctx.log.error({ err, runId }, 'finishing hive5-core run failed'));
    },
  };
  core.bind(runId, { sessionId: input.sessionId, lastSeq: input.lastSeq, handlers });
  return handlers;
}

async function reattach(d: RunBackendDeps, row: CoreRunRow, client: Hive5CoreClient): Promise<void> {
  const h = await d.rehydrate(row.id);
  if (!h) throw new Error('run not found');
  const { live, agent, io } = h;
  d.coreRuns.set(row.id, { sessionId: row.coreSessionId, client });
  const handlers = bindCore(d, live, agent, io, live.executorUserId, client, { sessionId: row.coreSessionId, lastSeq: row.coreLastSeq });
  live.execution = coreExecution(d, row.id, client, 'agentSessionNotAvailable');
  for (const approval of await pendingExternalApprovals(d.ctx.db, row.id)) {
    handlers.approval({
      requestId: approval.externalId,
      sessionId: row.coreSessionId ?? '',
      tool: approval.tool ?? '',
      input: approval.input,
      toolUseId: null,
      title: approval.title,
      detail: approval.detail || null,
      createdAt: approval.createdAt,
    });
  }
}

async function reattachCoreRuns(d: RunBackendDeps): Promise<Id[]> {
  const { ctx } = d;
  const core = d.core;
  if (!core || (d.runtime ?? 'sdk') === 'sdk') return [];
  const rows = await activeCoreRuns(ctx.db);
  const client = await core.connect({ force: true });
  if (!client) {
    if (rows.length) ctx.log.warn({ runs: rows.length }, 'hive5-core unreachable on boot: its runs are failed');
    return [];
  }
  const kept: Id[] = [];
  for (const row of rows) {
    try {
      await reattach(d, row, client);
      kept.push(row.id);
    } catch (err) {
      ctx.log.warn({ err, runId: row.id }, 're-attaching hive5-core run failed');
    }
  }
  await core.startSubscription();
  if (kept.length) {
    ctx.log.info({ runs: kept.length }, 're-attached hive5-core runs');
    void core.resync({ waitForReplayMs: 5000 }).catch((err: unknown) => ctx.log.warn({ err }, 'hive5-core resync failed'));
  }
  return kept;
}

export function createCoreBackend(d: RunBackendDeps) {
  return {
    execute: (run: BackendRun) => executeOnCore(d, run),
    reattachAll: () => reattachCoreRuns(d),
  };
}

export type CoreBackend = ReturnType<typeof createCoreBackend>;
