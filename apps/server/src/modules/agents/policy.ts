import {
  AGENT_INVOCATION_MODE_LABELS,
  canInvokeAgent,
  DEFAULT_AGENT_INVOCATION_POLICY,
  makeProvenance,
  provenanceHasOwnerAuthority,
  RUN_TRIGGER_KINDS,
  type AgentInvocationPolicy,
  type AgentPermissionMode,
  type AgentRunContext,
  type Id,
  type RunProvenance,
  type RunTriggerKind,
} from '@hive/contracts';
import type { AgentDetails } from './types.ts';

export function agentOwnerId(agent: Pick<AgentDetails, 'ownerId' | 'authorId'>): Id | null {
  return agent.ownerId ?? agent.authorId ?? null;
}

export function invocationPolicyOf(agent: Pick<AgentDetails, 'invocationPolicy'>): AgentInvocationPolicy {
  const p = agent.invocationPolicy;
  return p && typeof p === 'object' && typeof p.mode === 'string' ? { mode: p.mode, allowlist: Array.isArray(p.allowlist) ? p.allowlist : [] } : DEFAULT_AGENT_INVOCATION_POLICY;
}

export type OwnerCommand = 'stop' | 'reset' | 'off' | 'on';

const MENTION_MARKUP = /@\[[^\]\n]{1,120}\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

export function parseOwnerCommand(body: string): OwnerCommand | null {
  const text = body
    .replace(MENTION_MARKUP, ' ')
    .replace(/(^|\s)@[\p{L}\p{N}][\p{L}\p{N}._-]*/giu, ' ')
    .trim();
  const m = /^!(stop|reset|off|on)[.!]?$/i.exec(text);
  return m ? (m[1]!.toLowerCase() as OwnerCommand) : null;
}

export const OWNER_COMMAND_HELP = 'Owner commands: `!stop` stops the current run, `!reset` starts a new session, `!off` turns the agent off, `!on` turns it on again.';

export type InvocationVia = 'chat' | 'other';

export interface InvocationInput {
  agent: Pick<AgentDetails, 'ownerId' | 'authorId' | 'invocationPolicy' | 'disabledAt'>;
  callerId: Id;
  callerIsAdmin: boolean;
  via: InvocationVia;
  callerIsChannelMember: boolean;
}

export type InvocationDecision = { allowed: true } | { allowed: false; reason: 'disabled' | 'policy' };

export function decideInvocation(input: InvocationInput): InvocationDecision {
  if (input.agent.disabledAt) return { allowed: false, reason: 'disabled' };
  const ownerId = agentOwnerId(input.agent);
  const isOwner = ownerId !== null ? input.callerId === ownerId : input.callerIsAdmin;
  if (isOwner) return { allowed: true };
  const policy = invocationPolicyOf(input.agent);
  if (input.via === 'chat') {
    return canInvokeAgent({ policy, ownerId, callerId: input.callerId, callerIsChannelMember: input.callerIsChannelMember }) ? { allowed: true } : { allowed: false, reason: 'policy' };
  }
  switch (policy.mode) {
    case 'channel_members':
      return { allowed: true };
    case 'allowlist':
      return policy.allowlist.includes(input.callerId) ? { allowed: true } : { allowed: false, reason: 'policy' };
    case 'owner':
    case 'nobody':
      return { allowed: false, reason: 'policy' };
  }
}

export function refusalMessage(input: { agentName: string; reason: 'disabled' | 'policy'; policy: AgentInvocationPolicy; ownerName: string | null; via: InvocationVia }): string {
  const owner = input.ownerName ? `the agent owner (${input.ownerName})` : 'the agent owner';
  if (input.reason === 'disabled') {
    return `Agent ${input.agentName} is turned off (command \`!off\`). ${owner[0]!.toUpperCase()}${owner.slice(1)} or an admin can turn it on, with the \`!on\` command or on the agent page.`;
  }
  const who = AGENT_INVOCATION_MODE_LABELS[input.policy.mode].toLowerCase();
  const where = input.via === 'chat' ? 'call this agent' : 'run this agent in workflows, automations and tasks';
  return `You cannot ${where}. The "Who can call me" setting: ${who}. Ask ${input.ownerName ?? 'the agent owner'} for access.`;
}

export interface ProvenanceInput {
  agentOwnerId: Id | null;
  actingUserId: Id;
  context: AgentRunContext;
  chatTrigger?: { messageId: Id; authorKind: 'user' | 'agent' | 'system'; authorId: Id | null; parentRunId?: Id | null } | null;
  parentProvenance?: RunProvenance | null;
}

const isKind = (k: unknown): k is RunTriggerKind => typeof k === 'string' && (RUN_TRIGGER_KINDS as readonly string[]).includes(k);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v.slice(0, 300) : undefined);

export function deriveProvenance(input: ProvenanceInput): RunProvenance {
  const { context, actingUserId } = input;
  const given = context.provenance;
  let kind: RunTriggerKind;
  let actorId: Id | undefined;
  let sourceId: string | undefined;
  if (given && isKind(given.kind)) {
    kind = given.kind;
    actorId = str(given.actorId);
    sourceId = str(given.sourceId);
  } else if (input.chatTrigger) {
    if (input.chatTrigger.authorKind === 'agent') {
      kind = 'agent';
      actorId = input.chatTrigger.authorId ?? undefined;
      sourceId = input.chatTrigger.parentRunId ?? input.chatTrigger.messageId;
    } else {
      kind = 'user';
      actorId = actingUserId;
      sourceId = input.chatTrigger.messageId;
    }
  } else if (typeof context.workflowRunId === 'string' && context.workflowRunId) {
    kind = 'workflow';
    sourceId = context.workflowRunId;
  } else if (typeof context.automationId === 'string' && context.automationId) {
    kind = 'event';
    sourceId = context.automationId;
  } else {
    kind = 'user';
    actorId = actingUserId;
    const a2a = context['a2a'];
    if (a2a && typeof a2a === 'object' && typeof (a2a as { taskId?: unknown }).taskId === 'string') sourceId = `a2a:${(a2a as { taskId: string }).taskId}`;
    else if (typeof context['handoffId'] === 'string') sourceId = `handoff:${context['handoffId'] as string}`;
    else if (typeof context.taskId === 'string') sourceId = `task:${context.taskId}`;
  }
  const actingIsOwner = input.agentOwnerId !== null && input.agentOwnerId === actingUserId;
  const base = makeProvenance(kind, {
    ...(actorId ? { actorId } : {}),
    ...(sourceId ? { sourceId } : {}),
    ownerId: input.agentOwnerId,
    parentOnBehalfOfOwner: actingIsOwner && (input.parentProvenance ? input.parentProvenance.onBehalfOfOwner : true),
  });
  const onBehalfOfOwner = base.onBehalfOfOwner && actingIsOwner && (given?.onBehalfOfOwner ?? true);
  return { ...base, onBehalfOfOwner };
}

export interface RunCapabilities {
  ownerAuthority: boolean;
  agentMemory: boolean;
  agentPrivateMemory: boolean;
  personalMemory: boolean;
  postAnywhere: boolean;
  resume: boolean;
  autoApproveTools: boolean;
}

export const FULL_CAPABILITIES: RunCapabilities = { ownerAuthority: true, agentMemory: true, agentPrivateMemory: true, personalMemory: true, postAnywhere: true, resume: true, autoApproveTools: true };

export function capabilitiesFor(provenance: RunProvenance | null | undefined, actingUserId: Id): RunCapabilities {
  if (!provenance) return FULL_CAPABILITIES;
  const ownerAuthority = provenanceHasOwnerAuthority(provenance);
  const untrusted = provenance.kind === 'webhook' || provenance.kind === 'event' || provenance.kind === 'agent';
  const selfTriggered = !untrusted && provenance.actorId === actingUserId;
  const personal = ownerAuthority || selfTriggered;
  return { ownerAuthority, agentMemory: personal, agentPrivateMemory: ownerAuthority, personalMemory: personal, postAnywhere: personal, resume: personal, autoApproveTools: personal };
}

export function effectivePermissionMode(mode: AgentPermissionMode, caps: Pick<RunCapabilities, 'autoApproveTools'>): AgentPermissionMode {
  return mode === 'full' && !caps.autoApproveTools ? 'ask_first' : mode;
}

export function executorPermissionMode(mode: AgentPermissionMode, caps: Pick<RunCapabilities, 'autoApproveTools'>, serverStops: boolean, provider: string): AgentPermissionMode {
  const effective = effectivePermissionMode(mode, caps);
  return effective === 'full' && serverStops && !PROVIDERS_ASKING_IN_FULL.has(provider) ? 'ask_first' : effective;
}

const PROVIDERS_ASKING_IN_FULL = new Set(['codex']);

export function describeRestrictions(c: RunCapabilities): string[] {
  const out: string[] = [];
  if (!c.agentMemory) out.push('without the agent memory and its private knowledge');
  else if (!c.agentPrivateMemory) out.push('only the agent memory shared with the team (without the owner private entries)');
  if (!c.personalMemory) out.push('without the personal memory and private knowledge of the account owner');
  if (!c.postAnywhere) out.push('messages only in this conversation and in public channels');
  if (!c.resume) out.push('without resuming earlier conversations');
  if (!c.autoApproveTools) out.push('tools need permission (instead of the "full access" mode)');
  return out;
}
