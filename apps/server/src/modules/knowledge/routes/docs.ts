import { z } from 'zod';
import { notFound, routeParams, sm, parseRequest } from '../../../sdk.ts';
import type { KnowledgeRoutes } from './access.ts';
import { createDocSchema, csv, docType, idParams, scopeKind, searchOptions, strip, toKnowledgeScope, updateDocSchema, uuid, versionParams } from './schemas.ts';

export function registerDocRoutes(rt: KnowledgeRoutes): void {
  const { app, auth, k, member, userOnly, me } = rt;

  app.get('/docs', member, async (req) => {
    const q = parseRequest(
      z.object({
        scope: scopeKind.optional(),
        projectId: uuid.optional(),
        ownerId: uuid.optional(),
        type: docType.optional(),
        tag: z.string().max(60).optional(),
        limit: z.coerce.number().int().min(1).max(1000).optional(),
      }),
      req.query,
    );
    const docs = await k.listDocs({ orgId: auth.org(req).id, viewer: me(req), ...strip(q) });
    return { docs };
  });

  app.get('/search', member, async (req) => {
    const q = parseRequest(
      z
        .object({
          q: z.string().max(500).default(''),
          scopes: csv(scopeKind),
          types: csv(docType),
          projectId: uuid.optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        })
        .merge(searchOptions),
      req.query,
    );
    const result = await k.searchDetailed({
      orgId: auth.org(req).id,
      viewer: me(req),
      query: q.q,
      ...(q.scopes ? { scopes: q.scopes } : {}),
      ...(q.types ? { types: q.types } : {}),
      ...(q.projectId ? { projectId: q.projectId } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.mode ? { mode: q.mode } : {}),
      ...(q.minScore !== undefined ? { minScore: q.minScore } : {}),
    });
    return result;
  });

  app.get('/tree', member, async (req) => ({ counts: await k.treeCounts(auth.org(req).id, me(req)) }));

  app.get('/tags', member, async (req) => ({ tags: await k.tags(auth.org(req).id, me(req)) }));

  app.post('/docs', member, async (req, reply) => {
    const body = parseRequest(createDocSchema, req.body);
    const user = auth.user(req);
    const doc = await k.write({
      scope: toKnowledgeScope(body.scope, auth.org(req).id, user.id),
      type: body.type,
      title: body.title,
      body: body.body,
      tags: body.tags,
      links: body.links,
      author: { kind: 'user', id: user.id },
      ...(body.message ? { message: body.message } : {}),
    });
    return reply.status(201).send({ doc });
  });

  app.get('/docs/:id', userOnly, async (req) => k.docDetail(routeParams(req, idParams).id, me(req)));

  app.patch('/docs/:id', userOnly, async (req) => {
    const id = routeParams(req, idParams).id;
    const body = parseRequest(updateDocSchema, req.body);
    const user = auth.user(req);
    const existing = await k.readDoc({ docId: id, viewer: me(req) });
    if (!existing) throw notFound(sm('documentDoesNotExist'));
    const scope = body.scope ? toKnowledgeScope(body.scope, existing.scope.orgId, user.id) : existing.scope;
    const doc = await k.write({
      id,
      scope,
      type: body.type ?? existing.type,
      title: body.title ?? existing.title,
      body: body.body ?? existing.body,
      tags: body.tags ?? existing.tags,
      links: body.links ?? existing.links,
      author: { kind: 'user', id: user.id },
      ...(body.expectedVersion !== undefined ? { expectedVersion: body.expectedVersion } : {}),
      ...(body.message ? { message: body.message } : {}),
    });
    return { doc };
  });

  app.delete('/docs/:id', userOnly, async (req) => {
    await k.deleteDoc({ docId: routeParams(req, idParams).id, actor: me(req) });
    return { ok: true };
  });

  app.get('/docs/:id/versions', userOnly, async (req) => ({ versions: await k.versions(routeParams(req, idParams).id, me(req)) }));

  app.post('/docs/:id/versions/:version/restore', userOnly, async (req) => {
    const { id, version } = routeParams(req, versionParams);
    return { doc: await k.restoreVersion(id, version, me(req)) };
  });
}
