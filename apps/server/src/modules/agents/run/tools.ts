import type { AgentRunContext, Id } from '@hive/contracts';
import type { ToolCallContext, ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../../sdk.ts';
import { runParticipants } from '../access.ts';
import type { ApprovalCenter, ApprovalOutcome } from '../approvals.ts';
import { getRunLongFlow, recordDecision } from '../decide-and-report.ts';
import { replyStylePerson } from '../learning.ts';
import { listOpenQuestions } from '../open-questions.ts';
import { capabilitiesFor, type RunCapabilities } from '../policy.ts';
import { setupStatus } from '../setup-status.ts';
import { proposeAction } from '../action-proposals.ts';
import { refuseWritesWhenReadOnly } from '../plan-tools.ts';
import * as repo from '../repo.ts';
import { recordFlow } from '../review-flow.ts';
import type { RunToolSet } from '../run-mcp.ts';
import type { LiveRun, RunIO } from '../runner.ts';
import { DISPATCHED_RUN_STATUSES } from '../status.ts';
import { loadAppTools } from '../apps.ts';
import { runProjectLoader } from '../tool-project.ts';
import { buildHiveTools, type HiveToolsContext } from '../tools.ts';
import type { AgentDetails } from '../types.ts';
import { requireApprovedCalls } from './tool-gate.ts';

type RunOptions = { actingUserId: Id; context: AgentRunContext };
type StoredRun = NonNullable<Awaited<ReturnType<typeof repo.getRun>>>;
type RequestApproval = (input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown; signal?: AbortSignal }) => Promise<ApprovalOutcome>;

async function modulesOffIn(ctx: ModuleContext, orgId: Id): Promise<string[]> {
  return (await ctx.services.optional('modules')?.offIds(orgId)) ?? [];
}

async function decisionTools(ctx: ModuleContext, runId: Id): Promise<Pick<HiveToolsContext, 'decisionMode' | 'recordDecision'>> {
  const longFlow = await getRunLongFlow(ctx.db, runId);
  return { decisionMode: longFlow ? 'decide_and_report' : 'ask', recordDecision: (decision) => recordDecision(ctx, { runId, decision }) };
}

function statusAndQuestionTools(
  ctx: ModuleContext,
  agent: AgentDetails,
  options: RunOptions,
  runId: Id,
): Pick<HiveToolsContext, 'setStatusLine' | 'listOpenQuestions' | 'setupStatus' | 'proposeAction'> {
  const runChannelId = typeof options.context.channelId === 'string' ? options.context.channelId : null;
  return {
    setupStatus: () => setupStatus(ctx, { orgId: agent.orgId, userId: options.actingUserId }),
    proposeAction: async ({ action, reason }) => {
      if (!runChannelId) return { error: 'An action card works only in a chat conversation; this run does not come from one. Describe the step in your reply instead.' };
      const { threadId, conversationId } = options.context as { threadId?: unknown; conversationId?: unknown };
      return proposeAction(ctx, {
        orgId: agent.orgId,
        agentId: agent.id,
        runId,
        actingUserId: options.actingUserId,
        channelId: runChannelId,
        ...(typeof threadId === 'string' ? { threadId } : {}),
        ...(typeof conversationId === 'string' ? { conversationId } : {}),
        action,
        reason,
      });
    },
    setStatusLine: async (input) => {
      const line = await repo.setStatusLine(ctx.db, agent.id, { ...input, runId });
      const run = await repo.getRun(ctx.db, runId);
      const users = runParticipants(run ?? { actingUserId: options.actingUserId });
      await ctx.bus.emit('agent.status_line.changed', { agentId: agent.id, orgId: agent.orgId, statusLine: line }, { audience: { users } });
      return line;
    },
    listOpenQuestions: async (person) => {
      const defaultPerson = replyStylePerson(options.context.provenance, options.actingUserId) ?? options.actingUserId;
      const members = await ctx.identity.listMembers(agent.orgId);
      const q = person?.trim().toLowerCase().replace(/^@/, '') ?? '';
      const found =
        !q || q === 'me'
          ? members.find((m) => m.userId === defaultPerson)
          : (members.find((m) => m.userId === person || m.user.email.toLowerCase() === q) ??
            members.find((m) => m.user.name.toLowerCase() === q) ??
            members.find((m) => m.user.name.toLowerCase().startsWith(q)));
      if (!found) return { person: null, questions: [] };
      const questions = await listOpenQuestions(ctx, { orgId: agent.orgId, personId: found.userId, viewerId: options.actingUserId, runChannelId, limit: 20 });
      return { person: { id: found.userId, name: found.user.name }, questions };
    },
  };
}

function canvasTools(ctx: ModuleContext, agent: AgentDetails, options: RunOptions, caps: RunCapabilities, modulesOff: readonly string[]): ToolDefinition[] {
  if (modulesOff.includes('canvas')) return [];
  try {
    return (
      ctx.services.optional('canvas')?.agentTools({
        orgId: agent.orgId,
        agentId: agent.id,
        actingUserId: options.actingUserId,
        channelId: options.context.channelId ?? null,
        onlyRunChannelOrPublic: !caps.postAnywhere,
      }) ?? []
    );
  } catch (err) {
    ctx.log.warn({ err, orgId: agent.orgId }, 'canvas tools unavailable');
    return [];
  }
}

function remoteAgentTools(ctx: ModuleContext, orgId: Id, modulesOff: readonly string[]): ToolDefinition[] {
  if (modulesOff.includes('a2a')) return [];
  try {
    return ctx.services.optional('a2a')?.agentTools(orgId) ?? [];
  } catch (err) {
    ctx.log.warn({ err, orgId }, 'remote agent tools unavailable');
    return [];
  }
}

interface RunToolsDeps {
  ctx: ModuleContext;
  approvals: Pick<ApprovalCenter, 'pendingForRun'>;
  approvalRequester(live: LiveRun, agent: AgentDetails, io: RunIO, actingUserId: Id): RequestApproval;
  planTools(live: LiveRun, tools: ToolDefinition[]): ToolDefinition[];
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
}

export type BuiltRunTools = RunToolSet & { unavailable: { slug: string; reason: string }[] };

export function createRunTools(d: RunToolsDeps) {
  const { ctx } = d;
  const cache = new Map<Id, Promise<RunToolSet | null>>();

  const build = async (live: LiveRun, agent: AgentDetails, io: RunIO, options: RunOptions): Promise<BuiltRunTools> => {
    const requestApproval = d.approvalRequester(live, agent, io, live.executorUserId);
    const modulesOff = await modulesOffIn(ctx, agent.orgId);
    const caps = capabilitiesFor(options.context.provenance, options.actingUserId);
    const hiveTools = buildHiveTools({
      services: ctx.services,
      log: ctx.log,
      agent,
      orgId: agent.orgId,
      actingUserId: options.actingUserId,
      runId: live.runId,
      context: options.context,
      capabilities: caps,
      ...statusAndQuestionTools(ctx, agent, options, live.runId),
      ...(await decisionTools(ctx, live.runId)),
      modulesOff,
      offersBrowser: (await ctx.services.optional('runners')?.offersBrowser(live.runId)) ?? false,
      recordFlow: (flows) => recordFlow(ctx, { runId: live.runId, orgId: agent.orgId, flows }),
      runProject: runProjectLoader(ctx, live.runId, agent.orgId),
      requestApproval: (r) => requestApproval({ kind: 'request', title: r.title, detail: r.detail }),
    });
    const apps = await loadAppTools(ctx, { orgId: agent.orgId, apps: agent.apps });
    const context: ToolCallContext = {
      orgId: agent.orgId,
      actingUserId: options.actingUserId,
      agentId: agent.id,
      runId: live.runId,
      ...(options.context.projectId ? { projectId: options.context.projectId } : {}),
    };
    const available = [...hiveTools, ...remoteAgentTools(ctx, agent.orgId, modulesOff), ...canvasTools(ctx, agent, options, caps, modulesOff), ...apps.tools];
    const tools = d.planTools(
      live,
      agent.permissions === 'read_only' ? refuseWritesWhenReadOnly(available) : requireApprovedCalls(available, { db: ctx.db, approvals: d.approvals, runId: live.runId, ask: requestApproval }),
    );
    return { tools, context, unavailable: apps.unavailable };
  };

  const forRun = async (runId: Id): Promise<RunToolSet | null> => {
    const cached = cache.get(runId);
    if (cached) return cached;
    const p = (async (): Promise<RunToolSet | null> => {
      const h = await d.rehydrate(runId);
      if (!h || !DISPATCHED_RUN_STATUSES.includes(h.run.status) || h.live.finished) return null;
      const set = await build(h.live, h.agent, h.io, { actingUserId: h.run.actingUserId, context: h.run.context });
      return { tools: set.tools, context: set.context };
    })();
    cache.set(runId, p);
    const set = await p.catch((err: unknown) => {
      ctx.log.warn({ err, runId }, 'building run tools failed');
      return null;
    });
    if (!set) cache.delete(runId);
    return set;
  };

  return {
    build,
    forRun,
    forget: (runId: Id): void => {
      cache.delete(runId);
    },
  };
}

export type RunTools = ReturnType<typeof createRunTools>;
