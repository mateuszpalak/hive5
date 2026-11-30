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

/**
 * PLAN §15.1 p.3 — agent safeguards: who may start the agent (p.3c), owner chat commands (p.3d)
 * and run provenance with the capabilities it unlocks (p.3b). Pure functions; the run manager
 * wires them to the database and the chat.
 */

// ---- ownership ---------------------------------------------------------------------------------

/** The agent's owner: `ownerId`, else its author (agents created before v3), else nobody. */
export function agentOwnerId(agent: Pick<AgentDetails, 'ownerId' | 'authorId'>): Id | null {
  return agent.ownerId ?? agent.authorId ?? null;
}

export function invocationPolicyOf(agent: Pick<AgentDetails, 'invocationPolicy'>): AgentInvocationPolicy {
  const p = agent.invocationPolicy;
  return p && typeof p === 'object' && typeof p.mode === 'string' ? { mode: p.mode, allowlist: Array.isArray(p.allowlist) ? p.allowlist : [] } : DEFAULT_AGENT_INVOCATION_POLICY;
}

// ---- owner commands (p.3d) ---------------------------------------------------------------------

export type OwnerCommand = 'stop' | 'reset' | 'off' | 'on';

const MENTION_MARKUP = /@\[[^\]\n]{1,120}\]\((?:user|agent):[0-9a-f-]{36}\)/gi;

/**
 * `@Agent !stop` / `!reset` / `!off` / `!on` (DM: just `!stop`). The command must be the whole
 * message (mentions and whitespace aside) so that ordinary prose with an exclamation mark never
 * triggers one.
 */
export function parseOwnerCommand(body: string): OwnerCommand | null {
  const text = body
    .replace(MENTION_MARKUP, ' ')
    .replace(/(^|\s)@[\p{L}\p{N}][\p{L}\p{N}._-]*/giu, ' ')
    .trim();
  const m = /^!(stop|reset|off|on)[.!]?$/i.exec(text);
  return m ? (m[1]!.toLowerCase() as OwnerCommand) : null;
}

export const OWNER_COMMAND_HELP = 'Owner commands: `!stop` stops the current run, `!reset` starts a new session, `!off` turns the agent off, `!on` turns it on again.';

// ---- invocation (p.3c) -------------------------------------------------------------------------

export type InvocationVia = 'chat' | 'other';

export interface InvocationInput {
  agent: Pick<AgentDetails, 'ownerId' | 'authorId' | 'invocationPolicy' | 'disabledAt'>;
  callerId: Id;
  /** org admins stand in for the owner of an agent without one */
  callerIsAdmin: boolean;
  via: InvocationVia;
  /** chat: the caller may post in the conversation the agent was called from */
  callerIsChannelMember: boolean;
}

export type InvocationDecision = { allowed: true } | { allowed: false; reason: 'disabled' | 'policy' };

/**
 * May the caller start a run of the agent?
 * - `!off` blocks everything (chat, workflows, automations) until the agent is switched on;
 * - the owner may always (an admin when the agent has no owner);
 * - chat (@mention, DM, agent→agent chains with the human of the chain as caller): the policy;
 * - other triggers (workflow step, automation, task, manual run, handoff, A2A) of a non-owner:
 *   `channel_members` (the open default) allows them, `allowlist` only for listed people,
 *   `owner` / `nobody` refuse — workflows and automations of the owner keep working.
 */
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

/** Polish refusal shown in the chat (the chat renders it as the agent's failed reply). */
export function refusalMessage(input: { agentName: string; reason: 'disabled' | 'policy'; policy: AgentInvocationPolicy; ownerName: string | null; via: InvocationVia }): string {
  const owner = input.ownerName ? `the agent owner (${input.ownerName})` : 'the agent owner';
  if (input.reason === 'disabled') {
    return `Agent ${input.agentName} is turned off (command \`!off\`). ${owner[0]!.toUpperCase()}${owner.slice(1)} or an admin can turn it on, with the \`!on\` command or on the agent page.`;
  }
  const who = AGENT_INVOCATION_MODE_LABELS[input.policy.mode].toLowerCase();
  const where = input.via === 'chat' ? 'call this agent' : 'run this agent in workflows, automations and tasks';
  return `You cannot ${where}. The "Who can call me" setting: ${who}. Ask ${input.ownerName ?? 'the agent owner'} for access.`;
}

// ---- provenance (p.3b) -------------------------------------------------------------------------

export interface ProvenanceInput {
  agentOwnerId: Id | null;
  actingUserId: Id;
  context: AgentRunContext;
  /** the chat message that started the run (author kind decides user vs agent) */
  chatTrigger?: { messageId: Id; authorKind: 'user' | 'agent' | 'system'; authorId: Id | null; parentRunId?: Id | null } | null;
  /** provenance of the parent run (agent → agent chains), when known */
  parentProvenance?: RunProvenance | null;
}

const isKind = (k: unknown): k is RunTriggerKind => typeof k === 'string' && (RUN_TRIGGER_KINDS as readonly string[]).includes(k);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v ? v.slice(0, 300) : undefined);

/**
 * Why this run exists. The kind / actor / source may come from the caller (`context.provenance`,
 * set by workflows and automations); `onBehalfOfOwner` is ALWAYS derived here and requires the
 * acting user to be the agent's owner — a caller can only downgrade it, never grant it.
 *
 * Without an explicit provenance:
 * - chat message by a person → user (actor = that person); by an agent → agent (actor = agent);
 * - workflow step → workflow (source = workflow run);
 * - automation → event (untrusted: without the automation module telling us it was the owner's
 *   own schedule we cannot tell a webhook from a schedule — fail safe);
 * - A2A → user (the authenticated token owner talks to their agent);
 * - task, handoff, manual run → user (actor = acting user).
 */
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
    // The actor is kept as given, never rewritten to the acting user: a "user" provenance whose
    // actor differs from the acting user is a third person's run (e.g. an admin's manual run of
    // someone else's automation, executed on the owner's account) and must not count as the acting
    // user's own — see `capabilitiesFor` (`selfTriggered` compares the original actor).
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
    // agent chains: the human of the chain is the acting user; an untrusted parent stays untrusted
    parentOnBehalfOfOwner: actingIsOwner && (input.parentProvenance ? input.parentProvenance.onBehalfOfOwner : true),
  });
  // makeProvenance trusts schedules / workflows of "the owner" — for an agent run the owner is the
  // agent's owner, so a workflow started by someone else does not carry the agent owner's authority
  const onBehalfOfOwner = base.onBehalfOfOwner && actingIsOwner && (given?.onBehalfOfOwner ?? true);
  return { ...base, onBehalfOfOwner };
}

// ---- capabilities (p.3b) -----------------------------------------------------------------------

/**
 * What a run may use. Owner-only capabilities need `onBehalfOfOwner`; runs triggered by a webhook,
 * an internal event or another person never get them:
 *
 * - `agentMemory`: the agent's memory shared with the team (PLQ-414 "shared agent"): every
 *   person who calls the agent themselves (chat, task, manual run, their own workflow) reads the
 *   memories marked `team` and adds new ones (always `team`). Untrusted triggers (webhook, event,
 *   agent chain without the owner's authority, someone else's automation) get none: not injected
 *   into the prompt, `recall`/`remember about=agent` refuse.
 * - `agentPrivateMemory` — owner-only: the agent memories written before PLQ-414 (`owner`
 *   visibility, until the owner shares them) and the agent's `agent` knowledge scope
 *   (`search_knowledge`/`read_knowledge`/`write_knowledge` with scope `agent` refuse without it).
 * - `personalMemory` — the acting user's personal memory and private (`user`) knowledge. A person
 *   who starts the agent themselves keeps their own; a run acting on the owner's account because
 *   of a webhook / event / someone else's workflow does not get the owner's.
 * - `postAnywhere` — `post_message` to any channel the acting user may post in. Without it only
 *   the run's own conversation and public channels (never private channels or DMs of the owner the
 *   triggerer cannot see).
 * - `resume` — continuing an earlier provider session of the acting user (`conversationKey`).
 * - `autoApproveTools`: an agent set to "full" runs its tools without asking. Only for runs with
 *   the owner's authority or started by the acting person themselves; a webhook / event /
 *   untrusted agent chain / someone else's workflow or automation gets "ask_first" instead (a
 *   prompt injection in a trigger payload must not get unattended Bash, Write or app tools) —
 *   approvals go to the acting user.
 *
 * Runs without provenance (recorded before v3) keep the v2 behaviour (everything allowed).
 */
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
  // the acting person started it themselves (chat, task, manual run, their own workflow)
  // (webhooks and events are never "the person themselves", whoever's account they run on; an
  // agent → agent chain only keeps what its parent run had — `onBehalfOfOwner` inherits it)
  const untrusted = provenance.kind === 'webhook' || provenance.kind === 'event' || provenance.kind === 'agent';
  // compares the run's real actor (never rewritten): a third person's run is not self-triggered
  const selfTriggered = !untrusted && provenance.actorId === actingUserId;
  const personal = ownerAuthority || selfTriggered;
  return { ownerAuthority, agentMemory: personal, agentPrivateMemory: ownerAuthority, personalMemory: personal, postAnywhere: personal, resume: personal, autoApproveTools: personal };
}

/** Permission mode the run really gets: "full" needs `autoApproveTools`, else "ask_first". */
export function effectivePermissionMode(mode: AgentPermissionMode, caps: Pick<RunCapabilities, 'autoApproveTools'>): AgentPermissionMode {
  return mode === 'full' && !caps.autoApproveTools ? 'ask_first' : mode;
}

/**
 * The mode handed to the executor (Agent SDK session, Hive5 Core, device). PLQ-434: with stop
 * rules on the server a "full" run runs as `ask_first`, so every non-read-only call reaches the
 * server, which allows it at once unless it hits a stop rule (`RunManager.#approvalRequester`).
 * Codex keeps `full` (network on) and asks by itself in that mode (`untrusted`, plugin 1.1.0 and
 * Hive5 Core's codex session), so it is not downgraded.
 */
export function executorPermissionMode(mode: AgentPermissionMode, caps: Pick<RunCapabilities, 'autoApproveTools'>, serverStops: boolean, provider: string): AgentPermissionMode {
  const effective = effectivePermissionMode(mode, caps);
  return effective === 'full' && serverStops && !PROVIDERS_ASKING_IN_FULL.has(provider) ? 'ask_first' : effective;
}

/** providers whose `full` mode still sends risky calls to Hive5 for a decision (PLQ-434) */
const PROVIDERS_ASKING_IN_FULL = new Set(['codex']);

/** Human-readable list for the run page / docs. */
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
