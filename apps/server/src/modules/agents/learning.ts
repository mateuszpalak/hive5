import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  AGENT_FEEDBACK_REASONS,
  agentFeedbackBodySchema,
  decideInstructionProposalBodySchema,
  lessonFromFeedback,
  MAX_PROPOSED_INSTRUCTIONS,
  roleAtLeast,
  type AgentFeedbackItem,
  type AgentFeedbackReason,
  type AgentFeedbackResult,
  type AgentFeedbackSummary,
  type AgentInstructionProposal,
  type AgentInstructionProposalStatus,
  type DashboardDecision,
  type Id,
  type OrgRole,
  type RunProvenance,
} from '@hive/contracts';
import type { ModuleContext, ServerLocale } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound, renderServerMessage, sm } from '../../sdk.ts';
import { isPendingSuggestion, saveLesson } from './lessons.ts';
import { agentOwnerId } from './policy.ts';
import * as repo from './repo.ts';
import type { AgentDetails, AgentsServiceImpl } from './types.ts';

/**
 * Agents learn from people (see contracts/agent-learning.ts):
 *
 *  - 👍 / 👎 on an agent reply is PRIVATE: only the rater sees what they clicked, the agent's
 *    owner and admins see totals and comments (stats), the channel never shows a 👎 count.
 *  - a 👎 with reasons or a comment writes a lesson to the agent's memory through the knowledge
 *    service (PR #20 visibility rules): from the agent's owner → `team` (every run uses it at once);
 *    from anyone else → an owner-only memory tagged `sugestia` that NO run uses (see
 *    `isPendingSuggestion`) until the owner accepts it with "Share with the team" (or deletes it).
 *    The rater's own memory is not used: a lesson is about the agent, and the owner keeps control.
 *  - the agent proposes new instructions for itself (`propose_instructions_change`); the owner or
 *    an admin accepts the diff (optionally edited) or rejects it (the reason becomes a lesson).
 */

type Row = Record<string, unknown>;

export { isPendingSuggestion };

/** tells the agent's owner that a lesson suggested by `giverId` waits for them */
export function lessonNotifier(ctx: ModuleContext, agent: Pick<AgentDetails, 'id' | 'name'>, giverId: Id) {
  return async (ownerId: Id, content: string): Promise<void> => {
    if (ownerId === giverId) return;
    const giver = await ctx.identity.getUser(giverId).catch(() => null);
    // PLQ-485 (D42): in the owner's language
    const locale = await ctx.identity.localeOf(ownerId);
    await ctx.bus.emit(
      'notification',
      {
        notification: {
          id: crypto.randomUUID(),
          kind: 'agent',
          title: renderServerMessage(locale, sm('notify.lessonSuggestion', { agent: agent.name })),
          body: `${giver ? giver.name || giver.email : renderServerMessage(locale, sm('notify.someoneFromTeam'))}: ${content}`.slice(0, 300),
          link: `/agents/${agent.id}`,
          createdAt: new Date().toISOString(),
        },
      },
      { audience: { users: [ownerId] } },
    );
  };
}

/**
 * Whose "Simple / Technical" applies to a run: the person who triggered it (chat, manual run,
 * task, their workflow or schedule: the acting user, or the real actor of the provenance). A
 * webhook or an event has no person behind it, so the agent keeps its own style.
 */
export function replyStylePerson(provenance: RunProvenance | null | undefined, actingUserId: Id): Id | null {
  if (!provenance) return actingUserId;
  if (provenance.kind === 'webhook' || provenance.kind === 'event') return null;
  return provenance.kind === 'user' && provenance.actorId ? provenance.actorId : actingUserId;
}

export function createLearning(ctx: ModuleContext, deps: { service: Pick<AgentsServiceImpl, 'updateAgent'> }) {
  const { db } = ctx;

  /** owner + admins of the agent's org (who see feedback stats and decide proposals) */
  async function managers(agent: AgentDetails): Promise<Id[]> {
    const members = await ctx.identity.listMembers(agent.orgId).catch(() => []);
    const ids = members.filter((m) => roleAtLeast(m.role, 'admin')).map((m) => m.userId);
    const owner = agentOwnerId(agent);
    return [...new Set([...(owner ? [owner] : []), ...ids])];
  }

  const canManage = (agent: AgentDetails, userId: Id, role: OrgRole | null) => agentOwnerId(agent) === userId || (role !== null && roleAtLeast(role, 'admin'));

  async function userName(id: Id | null): Promise<string | null> {
    if (!id) return null;
    const u = await ctx.identity.getUser(id).catch(() => null);
    return u ? u.name || u.email : null;
  }

  // ---- feedback -------------------------------------------------------------------------------

  /** the agent message the person rates: readable by them, finished, from an agent of their org */
  async function ratedMessage(userId: Id, messageId: Id) {
    const chat = ctx.services.optional('chat');
    if (!chat) throw notFound(sm('chatUnavailable'));
    const message = await chat.getMessage(messageId);
    if (!message || message.deletedAt || message.author.kind !== 'agent' || !message.author.id) throw notFound(sm('agentReplyNotFound'));
    if (!(await chat.canRead(userId, message.channelId))) throw notFound(sm('agentReplyNotFound'));
    if (message.metadata['streaming'] === true) throw badRequest(sm('agentStillReplyingRateWhenFinishes'));
    const agent = await repo.getAgent(db, message.author.id);
    if (!agent) throw notFound(sm('agentNotFound'));
    const role = await ctx.auth.getOrgRole(userId, agent.orgId);
    if (!role) throw notFound(sm('agentReplyNotFound'));
    const runId = typeof message.metadata['runId'] === 'string' && /^[0-9a-f-]{36}$/i.test(message.metadata['runId']) ? message.metadata['runId'] : null;
    return { message, agent, runId };
  }

  /**
   * Take back the lesson of a previous 👎: the owner's own lessons and suggestions still waiting
   * for the owner. A suggestion the owner already accepted is the owner's now; it stays.
   */
  async function withdrawLesson(agent: AgentDetails, userId: Id, memoryId: Id | null): Promise<void> {
    // `forget` is part of the knowledge implementation (duck-typed, like `readDoc` in tools.ts)
    const knowledge = ctx.services.optional('knowledge') as { forget?: (i: { orgId: Id; owner: { kind: 'agent'; id: Id }; memoryId: Id }) => Promise<boolean> } | undefined;
    if (!memoryId || !knowledge?.forget) return;
    const isOwner = agentOwnerId(agent) === userId;
    const [m] = await db<{ visibility: string; tags: string[] }[]>`SELECT visibility, tags FROM knowledge_memories WHERE id = ${memoryId}`.catch(() => []);
    if (!m) return;
    if (!isOwner && !isPendingSuggestion(m)) return;
    await knowledge.forget({ orgId: agent.orgId, owner: { kind: 'agent', id: agent.id }, memoryId }).catch((err: unknown) => ctx.log.warn({ err }, 'lesson withdraw failed'));
  }

  async function emitFeedback(agent: AgentDetails, messageId: Id, userId: Id) {
    await ctx.bus.emit('agent.feedback.changed', { agentId: agent.id, orgId: agent.orgId, messageId, userId }, { audience: { users: [...new Set([userId, ...(await managers(agent))])] } });
  }

  const feedback = {
    async put(userId: Id, raw: unknown): Promise<AgentFeedbackResult> {
      const body = agentFeedbackBodySchema.parse(raw);
      const { message, agent, runId } = await ratedMessage(userId, body.messageId);
      const reasons = body.rating === 'down' ? [...new Set(body.reasons)] : [];
      const comment = body.rating === 'down' ? body.comment : '';
      const [prev] = await db<{ memoryId: Id | null }[]>`SELECT memory_id FROM agent_feedback WHERE message_id = ${message.id} AND user_id = ${userId}`;
      await withdrawLesson(agent, userId, prev?.memoryId ?? null);

      const text = body.rating === 'down' ? lessonFromFeedback({ reasons, comment }) : null;
      let memoryId: Id | null = null;
      let lesson: AgentFeedbackResult['lesson'] = null;
      if (text) {
        // one lesson mechanism for every source (lessons.ts): owner → shared, others → suggestion
        const saved = await saveLesson(ctx.services.optional('knowledge'), { agent, giverId: userId, content: text, tags: ['ocena'], notifyOwner: lessonNotifier(ctx, agent, userId) }).catch(
          (err: unknown) => {
            ctx.log.warn({ err, agentId: agent.id }, 'lesson not stored');
            return null;
          },
        );
        memoryId = saved?.memoryId ?? null;
        lesson = saved?.state ?? null;
      }
      await db`
        INSERT INTO agent_feedback (org_id, agent_id, run_id, message_id, channel_id, user_id, rating, reasons, comment, memory_id)
        VALUES (${agent.orgId}, ${agent.id}, (SELECT id FROM agent_runs WHERE id = ${runId}), ${message.id}, ${message.channelId}, ${userId}, ${body.rating}, ${reasons}::text[], ${comment}, ${memoryId})
        ON CONFLICT (message_id, user_id) DO UPDATE SET
          rating = EXCLUDED.rating, reasons = EXCLUDED.reasons, comment = EXCLUDED.comment, memory_id = EXCLUDED.memory_id, updated_at = now()`;
      await emitFeedback(agent, message.id, userId);
      return { rating: body.rating, lesson, memoryId };
    },

    async remove(userId: Id, messageId: Id): Promise<void> {
      const [row] = await db<{ agentId: Id; memoryId: Id | null }[]>`DELETE FROM agent_feedback WHERE message_id = ${messageId} AND user_id = ${userId} RETURNING agent_id, memory_id`;
      if (!row) return;
      const agent = await repo.getAgent(db, row.agentId);
      if (!agent) return;
      await withdrawLesson(agent, userId, row.memoryId);
      await emitFeedback(agent, messageId, userId);
    },

    /** the person's own ratings in a channel (to show which thumb they clicked) */
    async mine(userId: Id, channelId: Id): Promise<Record<Id, 'up' | 'down'>> {
      const rows = await db<{ messageId: Id; rating: 'up' | 'down' }[]>`SELECT message_id, rating FROM agent_feedback WHERE user_id = ${userId} AND channel_id = ${channelId}`;
      return Object.fromEntries(rows.map((r) => [r.messageId, r.rating]));
    },

    async summary(agent: AgentDetails, days: number): Promise<AgentFeedbackSummary> {
      const since = new Date(Date.now() - days * 86_400_000).toISOString();
      const [counts] = await db<{ up: number; down: number }[]>`
        SELECT count(*) FILTER (WHERE rating = 'up')::int AS up, count(*) FILTER (WHERE rating = 'down')::int AS down
        FROM agent_feedback WHERE agent_id = ${agent.id} AND updated_at >= ${since}`;
      const reasons = await db<{ reason: AgentFeedbackReason; count: number }[]>`
        SELECT r AS reason, count(*)::int AS count FROM agent_feedback, unnest(reasons) AS r
        WHERE agent_id = ${agent.id} AND rating = 'down' AND updated_at >= ${since}
        GROUP BY r ORDER BY count DESC, r`;
      const recent = await db<(Omit<AgentFeedbackItem, 'user'> & { userId: Id; userName: string | null; userEmail: string })[]>`
        SELECT f.id, f.rating, f.reasons, f.comment, f.run_id, f.channel_id, f.message_id, f.memory_id, f.updated_at AS created_at,
               f.user_id, u.name AS user_name, u.email AS user_email
        FROM agent_feedback f JOIN users u ON u.id = f.user_id
        WHERE f.agent_id = ${agent.id} AND f.updated_at >= ${since}
        ORDER BY f.updated_at DESC LIMIT 20`;
      const known = new Set<string>(AGENT_FEEDBACK_REASONS);
      return {
        days,
        up: counts?.up ?? 0,
        down: counts?.down ?? 0,
        reasons: reasons.filter((r) => known.has(r.reason)),
        recent: recent.map(({ userId, userName: n, userEmail, ...r }) => ({ ...r, reasons: r.reasons.filter((x) => known.has(x)), user: { id: userId, name: n || userEmail } })),
      };
    },
  };

  // ---- instruction proposals ------------------------------------------------------------------

  const PROPOSAL_COLS = () => db`p.id, p.org_id, p.agent_id, a.name AS agent_name, p.run_id, p.proposed_by, pu.name AS proposed_by_name, pu.email AS proposed_by_email,
    p.base_instructions, p.proposed_instructions, a.instructions AS current_instructions, p.rationale, p.status,
    p.decided_by, du.name AS decided_by_name, du.email AS decided_by_email, p.decided_at, p.decision_note, p.applied_instructions, p.created_at`;
  const PROPOSAL_FROM = () => db`agent_instruction_proposals p JOIN agents a ON a.id = p.agent_id
    LEFT JOIN users pu ON pu.id = p.proposed_by LEFT JOIN users du ON du.id = p.decided_by`;

  function toProposal(r: Row): AgentInstructionProposal {
    const person = (id: unknown, name: unknown, email: unknown) => (typeof id === 'string' ? { id, name: (name as string) || (email as string) || '' } : null);
    return {
      id: r['id'] as Id,
      orgId: r['orgId'] as Id,
      agentId: r['agentId'] as Id,
      agentName: r['agentName'] as string,
      runId: (r['runId'] as Id | null) ?? null,
      proposedBy: person(r['proposedBy'], r['proposedByName'], r['proposedByEmail']),
      baseInstructions: r['baseInstructions'] as string,
      proposedInstructions: r['proposedInstructions'] as string,
      currentInstructions: r['currentInstructions'] as string,
      rationale: r['rationale'] as string,
      status: r['status'] as AgentInstructionProposalStatus,
      decidedBy: person(r['decidedBy'], r['decidedByName'], r['decidedByEmail']),
      decidedAt: (r['decidedAt'] as string | null) ?? null,
      decisionNote: r['decisionNote'] as string,
      appliedInstructions: (r['appliedInstructions'] as string | null) ?? null,
      createdAt: r['createdAt'] as string,
    };
  }

  async function getProposal(id: Id): Promise<AgentInstructionProposal | null> {
    const [r] = await db<Row[]>`SELECT ${PROPOSAL_COLS()} FROM ${PROPOSAL_FROM()} WHERE p.id = ${id}`;
    return r ? toProposal(r) : null;
  }

  async function emitProposal(agent: AgentDetails, proposalId: Id, status: AgentInstructionProposalStatus) {
    await ctx.bus.emit('agent.proposal.changed', { proposalId, agentId: agent.id, orgId: agent.orgId, status }, { audience: { users: await managers(agent) } });
  }

  const proposals = {
    async create(input: { agentId: Id; runId: Id | null; actingUserId: Id; instructions: string; rationale: string }): Promise<{ proposalId: Id; ownerName: string | null }> {
      const agent = await repo.getAgent(db, input.agentId);
      if (!agent || agent.archivedAt) throw notFound(sm('agentNotFound'));
      const proposed = input.instructions.replace(/\r\n/g, '\n');
      if (!proposed.trim()) throw badRequest(sm('giveFullNewTextInstructions'));
      if (proposed.length > MAX_PROPOSED_INSTRUCTIONS) throw badRequest(sm('instructionsMostCharacters', { MAX_PROPOSED_INSTRUCTIONS }));
      if (proposed.trim() === agent.instructions.trim()) throw badRequest(sm('proposalDoesNotChangeInstructions'));
      const rationale = input.rationale.trim().slice(0, 4000);
      const id = await db.begin(async (tx) => {
        // one open proposal per agent: a newer one replaces the older
        await tx`UPDATE agent_instruction_proposals SET status = 'superseded', decided_at = now() WHERE agent_id = ${agent.id} AND status = 'pending'`;
        const [row] = await tx<{ id: Id }[]>`
          INSERT INTO agent_instruction_proposals (org_id, agent_id, run_id, proposed_by, base_instructions, proposed_instructions, rationale)
          VALUES (${agent.orgId}, ${agent.id}, (SELECT id FROM agent_runs WHERE id = ${input.runId}), ${input.actingUserId}, ${agent.instructions}, ${proposed}, ${rationale})
          RETURNING id`;
        return row!.id;
      });
      await ctx.audit({
        orgId: agent.orgId,
        actor: { kind: 'agent', id: agent.id },
        action: 'agent.instructions.proposed',
        target: agent.id,
        data: { proposalId: id, runId: input.runId, onBehalfOf: input.actingUserId },
      });
      await emitProposal(agent, id, 'pending');
      const owner = agentOwnerId(agent);
      if (owner) {
        await ctx.bus.emit(
          'notification',
          {
            notification: {
              id: crypto.randomUUID(),
              kind: 'approval',
              title: renderServerMessage(await ctx.identity.localeOf(owner), sm('notify.instructionsProposal', { agent: agent.name })),
              body: rationale.slice(0, 200),
              link: `/agents/${agent.id}?proposal=${id}`,
              createdAt: new Date().toISOString(),
            },
          },
          { audience: { users: [owner] } },
        );
      }
      return { proposalId: id, ownerName: await userName(owner) };
    },

    async list(agentId: Id, status?: AgentInstructionProposalStatus): Promise<AgentInstructionProposal[]> {
      const rows = await db<Row[]>`
        SELECT ${PROPOSAL_COLS()} FROM ${PROPOSAL_FROM()}
        WHERE p.agent_id = ${agentId} ${status ? db`AND p.status = ${status}` : db`AND p.status <> 'superseded'`}
        ORDER BY p.created_at DESC LIMIT 20`;
      return rows.map(toProposal);
    },

    get: getProposal,

    async decide(proposalId: Id, userId: Id, raw: unknown): Promise<AgentInstructionProposal> {
      const body = decideInstructionProposalBodySchema.parse(raw);
      const p = await getProposal(proposalId);
      if (!p) throw notFound(sm('proposalNotFound'));
      const agent = await repo.getAgent(db, p.agentId);
      if (!agent || agent.archivedAt) throw notFound(sm('agentNotFound'));
      const role = await ctx.auth.getOrgRole(userId, agent.orgId);
      if (!role) throw notFound(sm('proposalNotFound'));
      if (!canManage(agent, userId, role)) throw forbidden(sm('agentOwnerAdminDecidesInstructionsChange'));
      if (p.status !== 'pending') throw conflict(p.status === 'superseded' ? sm('proposalSuperseded') : sm('proposalAlreadyDecided'));

      if (body.decision === 'accept') {
        const text = (body.instructions ?? p.proposedInstructions).replace(/\r\n/g, '\n');
        // claim the proposal first: two people accepting at once must not both apply
        const [claimed] = await db<{ id: Id }[]>`
          UPDATE agent_instruction_proposals SET status = 'accepted', decided_by = ${userId}, decided_at = now(), applied_instructions = ${text}
          WHERE id = ${p.id} AND status = 'pending' RETURNING id`;
        if (!claimed) throw conflict(sm('proposalAlreadyDecided'));
        try {
          await deps.service.updateAgent(agent.id, { instructions: text }, userId);
        } catch (err) {
          await db`UPDATE agent_instruction_proposals SET status = 'pending', decided_by = NULL, decided_at = NULL, applied_instructions = NULL WHERE id = ${p.id}`;
          throw err;
        }
        await ctx.audit({
          orgId: agent.orgId,
          actor: { kind: 'user', id: userId },
          action: 'agent.instructions.proposal.accepted',
          target: agent.id,
          data: { proposalId: p.id, edited: text !== p.proposedInstructions, previousLength: agent.instructions.length, newLength: text.length },
        });
      } else {
        const reason = body.reason?.trim() ?? '';
        const [claimed] = await db<{ id: Id }[]>`
          UPDATE agent_instruction_proposals SET status = 'rejected', decided_by = ${userId}, decided_at = now(), decision_note = ${reason}
          WHERE id = ${p.id} AND status = 'pending' RETURNING id`;
        if (!claimed) throw conflict(sm('proposalAlreadyDecided'));
        if (reason) {
          // same rule as every lesson (lessons.ts): the owner's reason is shared, an admin's waits for the owner
          await saveLesson(ctx.services.optional('knowledge'), {
            agent,
            giverId: userId,
            content: `Lesson: your proposal to change the instructions was rejected. Reason: ${reason.replace(/\s+/g, ' ')}`,
            tags: ['propozycja-instrukcji'],
            notifyOwner: lessonNotifier(ctx, agent, userId),
          }).catch((err: unknown) => ctx.log.warn({ err }, 'rejection lesson not stored'));
        }
        await ctx.audit({
          orgId: agent.orgId,
          actor: { kind: 'user', id: userId },
          action: 'agent.instructions.proposal.rejected',
          target: agent.id,
          data: { proposalId: p.id, withReason: Boolean(reason) },
        });
      }
      await emitProposal(agent, p.id, body.decision === 'accept' ? 'accepted' : 'rejected');
      return (await getProposal(p.id))!;
    },

    /** Dashboard / Inbox: pending proposals of the viewer's agents (owner = ownerId ?? authorId) */
    async decisionsFor(orgId: Id, userId: Id, locale: ServerLocale = 'en'): Promise<DashboardDecision[]> {
      const rows = await db<{ id: Id; agentId: Id; agentName: string; rationale: string; createdAt: string }[]>`
        SELECT p.id, p.agent_id, a.name AS agent_name, p.rationale, p.created_at
        FROM agent_instruction_proposals p JOIN agents a ON a.id = p.agent_id
        WHERE p.org_id = ${orgId} AND p.status = 'pending' AND a.archived_at IS NULL AND coalesce(a.owner_id, a.author_id) = ${userId}
        ORDER BY p.created_at DESC LIMIT 20`;
      return rows.map((r) => ({
        key: `instructions_proposal:${r.id}`,
        kind: 'instructions_proposal',
        title: renderServerMessage(locale, sm('notify.instructionsProposal', { agent: r.agentName })),
        ...(r.rationale ? { detail: r.rationale.slice(0, 300) } : {}),
        link: `/agents/${r.agentId}?proposal=${r.id}`,
        createdAt: r.createdAt,
        projectId: null,
        ref: { proposalId: r.id, agentId: r.agentId },
        from: r.agentName,
      }));
    },
  };

  return { feedback, proposals, canManage };
}

export type Learning = ReturnType<typeof createLearning>;

const uuid = z.string().uuid('Invalid identifier');

export function registerLearningRoutes(ctx: ModuleContext, learning: Learning): void {
  const { app, auth, db } = ctx;
  const signedIn = { preHandler: auth.requireUser };

  async function managedAgent(req: FastifyRequest): Promise<AgentDetails> {
    const { agentId } = z.object({ agentId: uuid }).parse(req.params);
    const user = auth.user(req);
    const agent = await repo.getAgent(db, agentId);
    if (!agent || agent.archivedAt) throw notFound(sm('agentNotFound'));
    const role = await auth.getOrgRole(user.id, agent.orgId);
    if (!role) throw notFound(sm('agentNotFound'));
    if (!learning.canManage(agent, user.id, role)) throw forbidden(sm('onlyAgentOwnerAdminsSee'));
    return agent;
  }

  // ---- feedback ----
  app.put('/feedback', signedIn, async (req) => ({ feedback: await learning.feedback.put(auth.user(req).id, req.body) }));

  app.delete('/feedback/:messageId', signedIn, async (req) => {
    const { messageId } = z.object({ messageId: uuid }).parse(req.params);
    await learning.feedback.remove(auth.user(req).id, messageId);
    return { ok: true };
  });

  app.get('/feedback/mine', signedIn, async (req) => {
    const { channelId } = z.object({ channelId: uuid }).parse(req.query);
    const user = auth.user(req);
    const chat = ctx.services.optional('chat');
    if (!chat || !(await chat.canRead(user.id, channelId))) return { ratings: {} };
    return { ratings: await learning.feedback.mine(user.id, channelId) };
  });

  app.get('/:agentId/feedback', signedIn, async (req) => {
    const agent = await managedAgent(req);
    const { days } = z.object({ days: z.coerce.number().int().min(1).max(366).default(30) }).parse(req.query);
    return learning.feedback.summary(agent, days);
  });

  // ---- instruction proposals ----
  app.get('/:agentId/proposals', signedIn, async (req) => {
    const agent = await managedAgent(req);
    const { status } = z.object({ status: z.enum(['pending', 'accepted', 'rejected']).optional() }).parse(req.query);
    return { proposals: await learning.proposals.list(agent.id, status) };
  });

  app.get('/proposals/:proposalId', signedIn, async (req) => {
    const { proposalId } = z.object({ proposalId: uuid }).parse(req.params);
    const user = auth.user(req);
    const p = await learning.proposals.get(proposalId);
    if (!p) throw notFound(sm('proposalNotFound'));
    const agent = await repo.getAgent(db, p.agentId);
    const role = agent ? await auth.getOrgRole(user.id, agent.orgId) : null;
    if (!agent || !role || !learning.canManage(agent, user.id, role)) throw notFound(sm('proposalNotFound'));
    return { proposal: p };
  });

  app.post('/proposals/:proposalId/decide', signedIn, async (req) => {
    const { proposalId } = z.object({ proposalId: uuid }).parse(req.params);
    return { proposal: await learning.proposals.decide(proposalId, auth.user(req).id, req.body ?? {}) };
  });
}
