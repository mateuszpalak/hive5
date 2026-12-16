import { z } from 'zod';
import { badRequest, sm, parseRequest } from '../../../sdk.ts';
import type { KnowledgeRoutes } from './access.ts';

export function registerSemanticRoutes(rt: KnowledgeRoutes): void {
  const { ctx, app, auth, semantic, member, admin } = rt;

  app.get('/semantic', member, async (req) => {
    const org = auth.org(req);
    return { status: await semantic.status(org.id), canManage: org.role === 'owner' || org.role === 'admin' };
  });

  app.put('/semantic/settings', admin, async (req) => {
    const body = parseRequest(z.object({ semanticEnabled: z.boolean() }), req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    const settings = await semantic.setSettings(org.id, body, user.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'knowledge.semantic.settings', data: { semanticEnabled: settings.semanticEnabled } });
    return { settings, status: await semantic.status(org.id) };
  });

  app.post('/semantic/reindex', admin, async (req) => {
    const org = auth.org(req);
    const user = auth.user(req);
    if (!semantic.embedder) throw badRequest(sm('semanticSearchTurnedOffServer'));
    await semantic.reindex(org.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'knowledge.semantic.reindex' });
    return { status: await semantic.status(org.id) };
  });
}
