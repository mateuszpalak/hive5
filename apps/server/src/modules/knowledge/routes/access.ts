import type { Actor } from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import type { SemanticIndex } from '../semantic/index.ts';
import type { Knowledge } from '../service.ts';

export type KnowledgeRoutes = ReturnType<typeof knowledgeRoutes>;

export function knowledgeRoutes(ctx: ModuleContext, k: Knowledge, semantic: SemanticIndex) {
  const { auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };
  const userOnly = { preHandler: auth.requireUser };
  const me = (req: Parameters<typeof auth.user>[0]): Actor => ({ kind: 'user', id: auth.user(req).id });
  return { ctx, app: ctx.app, auth, k, semantic, member, admin, userOnly, me };
}
