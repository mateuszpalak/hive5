import { z } from 'zod';
import { PENDING_MEMORY_CHOICES, type MemoryItem } from '@hive/contracts';
import { forbidden, notFound, routeParams, sm, parseRequest, requirePersonInApp } from '../../../sdk.ts';
import { MAX_MEMORY } from '../service.ts';
import type { KnowledgeRoutes } from './access.ts';
import { idParams, memoryOwnerQuery, searchOptions, strip, tagsSchema, uuid } from './schemas.ts';

export function registerMemoryRoutes(rt: KnowledgeRoutes): void {
  const { ctx, app, auth, k, member, me } = rt;

  async function agentOwnerSees(owner: { kind: 'user' | 'agent'; id: string }, userId: string, orgId: string): Promise<boolean> {
    if (owner.kind !== 'agent') return true;
    const agent = await ctx.services
      .optional('agents')
      ?.getAgent(owner.id)
      .catch(() => null);
    if (!agent || agent.orgId !== orgId) throw notFound(sm('agentNotFound'));
    return (agent.ownerId ?? agent.authorId) === userId;
  }

  async function teamMemory(orgId: string, agentId: string, memoryId: string): Promise<MemoryItem> {
    const memory = await k.getMemory({ orgId, owner: { kind: 'agent', id: agentId }, memoryId });
    if (memory?.visibility !== 'team') throw notFound(sm('entryDoesNotExist'));
    return memory;
  }

  app.get('/memories', member, async (req) => {
    const q = parseRequest(z.object({ q: z.string().max(500).optional(), limit: z.coerce.number().int().min(1).max(200).optional(), agentId: uuid.optional() }).merge(searchOptions), req.query);
    const org = auth.org(req);
    const owner = q.agentId ? ({ kind: 'agent', id: q.agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    if (!k.canAccessMemories(owner, viewer, 'read')) throw notFound();
    const isOwner = await agentOwnerSees(owner, auth.user(req).id, org.id);
    const result = await k.recallDetailed({
      orgId: org.id,
      owner,
      ...(isOwner ? {} : { sharedOnly: true }),
      ...(owner.kind === 'agent' ? { pendingFor: auth.user(req).id } : {}),
      ...(q.q ? { query: q.q } : {}),
      limit: q.limit ?? 200,
      ...(q.mode ? { mode: q.mode } : {}),
      ...(q.minScore !== undefined ? { minScore: q.minScore } : {}),
    });
    return { ...result, canShare: owner.kind === 'agent' && isOwner };
  });

  app.post('/memories', member, async (req, reply) => {
    const body = parseRequest(z.object({ content: z.string().trim().min(1).max(MAX_MEMORY), tags: tagsSchema.default([]) }), req.body);
    const { agentId } = parseRequest(memoryOwnerQuery, req.query);
    const org = auth.org(req);
    const owner = agentId ? ({ kind: 'agent', id: agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    const isOwner = await agentOwnerSees(owner, auth.user(req).id, org.id);
    if (!k.canAccessMemories(owner, viewer, 'write') && !(owner.kind === 'agent' && isOwner)) throw forbidden(sm('noPermissionMemory'));
    const memory = isOwner
      ? await k.remember({ orgId: org.id, owner, content: body.content, tags: body.tags })
      : await k.suggestMemory({ orgId: org.id, agentId: owner.id, giverId: auth.user(req).id, content: body.content, tags: body.tags });
    return reply.status(201).send({ memory });
  });

  app.post('/memories/:id/resolve', member, async (req) => {
    const id = routeParams(req, idParams).id;
    requirePersonInApp(auth.user(req));
    const body = parseRequest(z.object({ choice: z.enum(PENDING_MEMORY_CHOICES) }), req.body);
    const result = await k.resolvePendingMemory({ orgId: auth.org(req).id, userId: auth.user(req).id, memoryId: id, choice: body.choice });
    if (!result) throw notFound(sm('entryDoesNotExist'));
    return { memory: body.choice === 'discard' ? null : result.memory };
  });

  app.patch('/memories/:id', member, async (req) => {
    const id = routeParams(req, idParams).id;
    const body = parseRequest(z.object({ content: z.string().trim().min(1).max(MAX_MEMORY).optional(), tags: tagsSchema.optional(), visibility: z.literal('team').optional() }), req.body);
    const { agentId } = parseRequest(memoryOwnerQuery, req.query);
    const org = auth.org(req);
    const owner = agentId ? ({ kind: 'agent', id: agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    const isOwner = await agentOwnerSees(owner, auth.user(req).id, org.id);
    if (!k.canAccessMemories(owner, viewer, 'write') && !(owner.kind === 'agent' && isOwner)) throw notFound();
    if (body.visibility) requirePersonInApp(auth.user(req));
    if (body.visibility && (owner.kind !== 'agent' || !isOwner)) throw forbidden(sm('onlyAgentOwnerShareAgentMemory'));
    if (!isOwner) {
      const target = await teamMemory(org.id, owner.id, id);
      const change = { kind: 'edit', memoryId: target.id } as const;
      return { memory: await k.suggestMemory({ orgId: org.id, agentId: owner.id, giverId: auth.user(req).id, content: body.content ?? target.content, tags: body.tags ?? target.tags, change }) };
    }
    const memory = await k.updateMemory({ orgId: org.id, owner, memoryId: id, ...strip(body) });
    if (!memory) throw notFound(sm('entryDoesNotExist'));
    return { memory };
  });

  app.delete('/memories/:id', member, async (req) => {
    const id = routeParams(req, idParams).id;
    const { agentId } = parseRequest(memoryOwnerQuery, req.query);
    const org = auth.org(req);
    const owner = agentId ? ({ kind: 'agent', id: agentId } as const) : ({ kind: 'user', id: auth.user(req).id } as const);
    const viewer = await k.resolveViewer(me(req), org.id);
    const isOwner = await agentOwnerSees(owner, auth.user(req).id, org.id);
    if (!k.canAccessMemories(owner, viewer, 'write') && !(owner.kind === 'agent' && isOwner)) throw notFound();
    if (!isOwner) {
      const target = await teamMemory(org.id, owner.id, id);
      const change = { kind: 'remove', memoryId: target.id } as const;
      return { ok: true, suggestion: await k.suggestMemory({ orgId: org.id, agentId: owner.id, giverId: auth.user(req).id, content: target.content, tags: target.tags, change }) };
    }
    if (!(await k.forget({ orgId: org.id, owner, memoryId: id }))) throw notFound(sm('entryDoesNotExist'));
    return { ok: true };
  });
}
