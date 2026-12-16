import { z } from 'zod';
import type { AssigneeOption } from '../types.ts';
import type { TaskRoutes } from './access.ts';
import { uuid } from './schemas.ts';
import { parseRequest } from '../../../sdk.ts';

export function registerPickerRoutes(rt: TaskRoutes): void {
  const { ctx, app, auth, member } = rt;

  app.get('/assignees', member, async (req) => {
    const org = auth.org(req);
    const members = await ctx.identity.listMembers(org.id);
    const users: AssigneeOption[] = members.map((m) => ({ kind: 'user', id: m.userId, name: m.user.name, avatar: m.user.avatarUrl }));
    let agents: AssigneeOption[] = [];
    const agentsService = ctx.services.optional('agents');
    if (agentsService) {
      try {
        agents = (await agentsService.listAgents(org.id)).map((a) => ({ kind: 'agent', id: a.id, name: a.name, avatar: a.avatar, status: a.status }));
      } catch (err) {
        ctx.log.warn({ err }, 'tasks: listAgents failed');
      }
    }
    return { users, agents, agentsAvailable: !!agentsService };
  });

  app.get('/workflows', member, async (req) => {
    const org = auth.org(req);
    const q = parseRequest(z.object({ projectId: uuid.optional() }), req.query);
    const workflows = ctx.services.optional('taskWorkflows');
    if (!workflows) return { available: false, listable: false, workflows: [] };
    if ((await ctx.services.optional('modules')?.offIds(org.id))?.includes('workflows')) return { available: false, listable: false, workflows: [] };
    const defs = await workflows.listDefinitions(org.id, q.projectId ?? null);
    return {
      available: true,
      listable: true,
      workflows: defs
        .filter((d) => !q.projectId || !d.projectId || d.projectId === q.projectId)
        .map((d) => ({ id: d.id, name: d.name, description: d.description ?? '', projectId: d.projectId ?? null })),
    };
  });
}
