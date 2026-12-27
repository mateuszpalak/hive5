import { z } from 'zod';
import { roleAtLeast, type Id } from '@hive/contracts';
import { forbidden, notFound, type ModuleContext, sm, parseRequest } from '../../sdk.ts';
import * as repo from './repo.ts';
import { taskFor } from './task-access.ts';
import type { A2AServiceImpl } from './service.ts';

const idParams = z.object({ id: z.string().uuid() });
const agentParams = z.object({ agentId: z.string().uuid() });
const sendBody = z.object({
  text: z.string().trim().min(1, 'Type a message').max(100_000),
  contextId: z.string().max(200).nullish(),
  taskId: z.string().max(200).nullish(),
});
const testBody = z.object({ text: z.string().trim().min(1).max(10_000).default('Hi! This is a connection test from Hive5. Introduce yourself in one sentence.') });

export function registerRoutes(ctx: ModuleContext, service: A2AServiceImpl): void {
  const member = { preHandler: ctx.auth.requireOrgRole('member') };
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };

  const ownRemote = async (id: Id, userId: Id) => {
    const agent = await service.remote.get(id);
    if (!agent) throw notFound(sm('remoteAgentNotFound'));
    await ctx.auth.assertOrgRole(userId, agent.orgId);
    return agent;
  };

  ctx.app.get('/exposures', member, async (req) => ({ agents: await service.listExposures(ctx.auth.org(req).id) }));

  ctx.app.put('/exposures/:agentId', admin, async (req) => {
    const { agentId } = parseRequest(agentParams, req.params);
    const agent = await ctx.services.agents.getAgent(agentId);
    if (!agent || agent.orgId !== ctx.auth.org(req).id) throw notFound(sm('agentNotFound'));
    return { agent: await service.setExposure(agentId, ctx.auth.user(req).id, req.body ?? {}) };
  });

  ctx.app.get('/exposures/:agentId/card', member, async (req) => {
    const { agentId } = parseRequest(agentParams, req.params);
    const agent = await ctx.services.agents.getAgent(agentId);
    if (!agent || agent.orgId !== ctx.auth.org(req).id) throw notFound(sm('agentNotFound'));
    return { card: await service.previewCard(agentId) };
  });

  ctx.app.get('/remote-agents', member, async (req) => ({ remoteAgents: await service.remote.list(ctx.auth.org(req).id) }));

  ctx.app.get('/mentionables', member, async (req) => ({ remoteAgents: await service.mentionables(ctx.auth.org(req).id) }));

  ctx.app.post('/remote-agents', admin, async (req, reply) => {
    const remoteAgent = await service.remote.create(ctx.auth.org(req).id, ctx.auth.user(req).id, (req.body ?? {}) as never);
    return reply.code(201).send({ remoteAgent });
  });

  ctx.app.get('/remote-agents/:id', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    return { remoteAgent: repo.toPublic(await ownRemote(id, ctx.auth.user(req).id)) };
  });

  ctx.app.patch('/remote-agents/:id', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    return { remoteAgent: await service.remote.update(id, ctx.auth.user(req).id, req.body ?? {}) };
  });

  ctx.app.delete('/remote-agents/:id', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    await service.remote.remove(id, ctx.auth.user(req).id);
    return reply.code(204).send();
  });

  ctx.app.post('/remote-agents/:id/refresh', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    return { remoteAgent: await service.remote.refresh(id, ctx.auth.user(req).id) };
  });

  ctx.app.post('/remote-agents/:id/test', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const { text } = parseRequest(testBody, req.body ?? {});
    const user = ctx.auth.user(req);
    const remoteAgent = await service.remote.refresh(id, user.id);
    if (remoteAgent.status !== 'ok') return { remoteAgent, task: null };
    const task = await service.remote.send({
      remoteAgentId: id,
      actingUserId: user.id,
      text,
      context: { source: 'test' },
      signal: AbortSignal.timeout(120_000),
    });
    return { remoteAgent: (await service.getRemoteAgent(id)) ?? remoteAgent, task };
  });

  ctx.app.post('/remote-agents/:id/messages', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(sendBody, req.body ?? {});
    const user = ctx.auth.user(req);
    await ownRemote(id, user.id);
    const task = await service.remote.send({
      remoteAgentId: id,
      actingUserId: user.id,
      text: body.text,
      contextId: body.contextId ?? null,
      taskId: body.taskId ?? null,
      context: { source: 'api' },
    });
    return { task };
  });

  ctx.app.get('/remote-agents/:id/tasks', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const user = ctx.auth.user(req);
    const agent = await ownRemote(id, user.id);
    const all = (req.query as Record<string, unknown>)['all'] === '1';
    const role = await ctx.auth.getOrgRole(user.id, agent.orgId);
    if (all && !(role && roleAtLeast(role, 'admin'))) throw forbidden(sm('onlyAdminsSeeAllTasks'));
    const tasks = await service.remote.listTasks(id, all ? undefined : user.id, 50);
    return { tasks: tasks.map((task) => taskFor(user.id, task)) };
  });

  ctx.app.get('/tasks/:id', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const user = ctx.auth.user(req);
    const task = await repo.getRemoteTask(ctx.db, id);
    if (!task) throw notFound(sm('taskNotFound'));
    if (task.actingUserId !== user.id) await ctx.auth.assertOrgRole(user.id, task.orgId, 'admin');
    return { task: taskFor(user.id, task) };
  });

  ctx.app.post('/tasks/:id/cancel', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const user = ctx.auth.user(req);
    return { task: taskFor(user.id, await service.cancel(id, user.id)) };
  });
}
