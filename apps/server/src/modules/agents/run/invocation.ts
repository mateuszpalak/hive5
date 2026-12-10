import { canUseOwnerCommands, roleAtLeast, type AgentRunContext, type Id, type OrgRole, type RunAgentOptions } from '@hive/contracts';
import { HttpError, sm } from '../../../sdk.ts';
import { agentOwnerId, decideInvocation, invocationPolicyOf, OWNER_COMMAND_HELP, refusalMessage, type OwnerCommand } from '../policy.ts';
import * as repo from '../repo.ts';
import type { RunManagerDeps } from '../runner.ts';
import { resolveRunProject } from '../run-project.ts';
import { RUNNER_SERVER, type AgentDetails } from '../types.ts';
import { LiveRun } from './live.ts';

export interface ChatTrigger {
  messageId: Id;
  authorKind: 'user' | 'agent' | 'system';
  authorId: Id | null;
  body: string;
  parentRunId: Id | null;
}

export interface RunInvocationDeps extends Pick<RunManagerDeps, 'ctx'> {
  cancel(runId: Id, reason?: string): Promise<boolean>;
}

const uuidOrNull = (v: unknown): Id | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

async function chatTrigger(d: RunInvocationDeps, context: AgentRunContext): Promise<ChatTrigger | null> {
  const id = uuidOrNull(context['chatMessageId']);
  if (!id || !context.channelId) return null;
  const message = await d.ctx.services
    .optional('chat')
    ?.getMessage(id)
    .catch(() => null);
  if (!message || message.channelId !== context.channelId) return null;
  const meta = message.metadata ?? {};
  return {
    messageId: message.id,
    authorKind: message.author.kind,
    authorId: message.author.kind === 'system' ? null : message.author.id,
    body: message.body,
    parentRunId: uuidOrNull(meta['runId']) ?? uuidOrNull(meta['agentRunId']),
  };
}

async function assertInvocation(d: RunInvocationDeps, agent: AgentDetails, callerId: Id, role: OrgRole, context: AgentRunContext, trigger: ChatTrigger | null): Promise<void> {
  const { ctx } = d;
  const via = uuidOrNull(context['chatMessageId']) && context.channelId ? 'chat' : 'other';
  let member = false;
  if (via === 'chat') {
    member =
      (await ctx.services
        .optional('chat')
        ?.canWrite(callerId, context.channelId!)
        .catch(() => false)) ?? false;
  }
  const decision = decideInvocation({ agent, callerId, callerIsAdmin: roleAtLeast(role, 'admin'), via, callerIsChannelMember: member });
  if (decision.allowed) return;
  const ownerId = agentOwnerId(agent);
  const owner = ownerId ? await ctx.identity.getUser(ownerId).catch(() => null) : null;
  const message = refusalMessage({ agentName: agent.name, reason: decision.reason, policy: invocationPolicyOf(agent), ownerName: owner ? owner.name || owner.email : null, via });
  await ctx.audit({
    orgId: agent.orgId,
    actor: { kind: 'user', id: callerId },
    action: 'agent.invocation.refused',
    target: agent.id,
    data: {
      reason: decision.reason,
      via,
      ...(trigger ? { messageId: trigger.messageId } : {}),
      ...(context.workflowRunId ? { workflowRunId: context.workflowRunId } : {}),
      ...(context.automationId ? { automationId: context.automationId } : {}),
    },
  });
  throw new HttpError(403, decision.reason === 'disabled' ? 'agent_disabled' : 'agent_invocation_denied', message);
}

async function ownerCommand(d: RunInvocationDeps, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, command: OwnerCommand, role: OrgRole): Promise<LiveRun> {
  const { ctx } = d;
  const callerId = options.actingUserId;
  if (!canUseOwnerCommands({ callerId, ownerId: agentOwnerId(agent), callerIsAdmin: roleAtLeast(role, 'admin') })) {
    throw new HttpError(403, 'owner_command_denied', sm('onlyAgentOwnerAdminGiveCommand', { command, name: agent.name }));
  }
  const user = await ctx.identity.getUser(callerId).catch(() => null);
  const who = user ? user.name || user.email : 'the owner';
  let reply: string;
  switch (command) {
    case 'stop': {
      const active = await repo.activeRunsOf(ctx.db, agent.id, options.context.channelId ?? null);
      const here = active.filter((r) => r.channelId === (options.context.channelId ?? null));
      const targets = here.length ? here : active;
      let stopped = 0;
      for (const r of targets) if (await d.cancel(r.id, `Stopped with the !stop command (${who})`).catch(() => false)) stopped++;
      reply = stopped ? `Stopped ${stopped === 1 ? 'the current run' : `the runs (${stopped})`} of the agent ${agent.name}.` : `Agent ${agent.name} has no run to stop now.`;
      break;
    }
    case 'reset':
      await repo.updateAgentRow(ctx.db, agent.id, { sessionResetAt: new Date().toISOString() });
      reply = `Starting over: the next conversations with the agent ${agent.name} will not continue the previous sessions.`;
      break;
    case 'off': {
      if (agent.disabledAt) {
        reply = `Agent ${agent.name} is already turned off. Turn it on with the \`!on\` command or on the agent page.`;
        break;
      }
      const updated = await repo.updateAgentRow(ctx.db, agent.id, { disabledAt: new Date().toISOString(), disabledBy: callerId });
      if (updated) await ctx.bus.emit('agent.updated', { agent: updated }, { audience: { org: agent.orgId } });
      reply = `Turned off the agent ${agent.name}. It will not answer mentions or run in workflows or automations until you turn it on (\`!on\` or on the agent page).`;
      break;
    }
    case 'on': {
      if (!agent.disabledAt) {
        reply = `Agent ${agent.name} is turned on. ${OWNER_COMMAND_HELP}`;
        break;
      }
      const updated = await repo.updateAgentRow(ctx.db, agent.id, { disabledAt: null, disabledBy: null });
      if (updated) await ctx.bus.emit('agent.updated', { agent: updated }, { audience: { org: agent.orgId } });
      reply = `Turned on the agent ${agent.name}; it answers mentions and runs in workflows again.`;
      break;
    }
  }
  await ctx.audit({ orgId: agent.orgId, actor: { kind: 'user', id: callerId }, action: `agent.command.${command}`, target: agent.id, data: { channelId: options.context.channelId ?? null } });
  const context: AgentRunContext = {
    ...options.context,
    ownerCommand: command,
    provenance: {
      kind: 'user',
      actorId: callerId,
      ...(options.context['chatMessageId'] ? { sourceId: String(options.context['chatMessageId']) } : {}),
      onBehalfOfOwner: callerId === agentOwnerId(agent),
    },
  };
  const run = await repo.insertRun(ctx.db, {
    agentId: agent.id,
    orgId: agent.orgId,
    actingUserId: callerId,
    prompt: `!${command}`,
    context,
    provider: agent.provider,
    model: null,
    runner: RUNNER_SERVER,
    runtime: 'sdk',
    provenance: context.provenance ?? null,
    projectId: await resolveRunProject(ctx, agent.orgId, context),
  });
  await repo.insertRunEvent(ctx.db, run.id, 0, { type: 'message', text: reply });
  await repo.insertRunEvent(ctx.db, run.id, 1, { type: 'done', result: reply, status: 'succeeded' });
  await repo.updateRun(ctx.db, run.id, { status: 'succeeded', result: reply, finished: true, eventCount: 2 });
  const live = new LiveRun({ runId: run.id, agentId: agent.id, orgId: agent.orgId, actingUserId: callerId });
  live.finish({ runId: run.id, status: 'succeeded', result: reply, error: null });
  return live;
}

export function createRunInvocation(d: RunInvocationDeps) {
  return {
    chatTrigger: (context: AgentRunContext) => chatTrigger(d, context),
    assertInvocation: (agent: AgentDetails, callerId: Id, role: OrgRole, context: AgentRunContext, trigger: ChatTrigger | null) => assertInvocation(d, agent, callerId, role, context, trigger),
    ownerCommand: (agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, command: OwnerCommand, role: OrgRole) => ownerCommand(d, agent, options, command, role),
  };
}

export type RunInvocation = ReturnType<typeof createRunInvocation>;
