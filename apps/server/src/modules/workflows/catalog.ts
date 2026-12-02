import { z } from 'zod';
import type { Id, OrgRole } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { BUILTIN_ACTIONS } from './executors.ts';

export interface ActionInfo {
  name: string;
  app: string;
  description: string;
  installed: boolean;
  /** JSON schema of the input (when the plugin could be loaded) */
  params: unknown;
}

/** What a workflow in this org can reference: the editor's catalog and the draft generator's inventory. */
export interface WorkflowCatalog {
  /** PLQ-539: `provider` / `model` are the agent's own settings (a step may override them) */
  agents: { id: Id; slug: string; name: string; avatar: string | null; role: string; status: string; disabled: boolean; provider: string; model: string }[];
  members: { id: Id; name: string; email: string; avatarUrl: string | null; role: OrgRole }[];
  actions: ActionInfo[];
  /** remote A2A agents can do agent steps too (config.remoteAgent = slug) */
  remoteAgents: { id: Id; slug: string; name: string; description: string }[];
}

export async function loadWorkflowCatalog(ctx: ModuleContext, orgId: Id): Promise<WorkflowCatalog> {
  const agentsSvc = ctx.services.optional('agents');
  const agents = agentsSvc
    ? (await agentsSvc.listAgents(orgId).catch(() => [])).map((a) => ({
        id: a.id,
        slug: a.slug,
        name: a.name,
        avatar: a.avatar,
        role: a.role,
        status: a.status,
        disabled: !!a.disabledAt,
        provider: a.provider,
        model: a.model,
      }))
    : [];
  const members = (await ctx.identity.listMembers(orgId)).map((m) => ({ id: m.userId, name: m.user.name, email: m.user.email, avatarUrl: m.user.avatarUrl, role: m.role }));
  const installedApps = new Set(
    (
      (await ctx.services
        .optional('marketplace')
        ?.getInstalled({ orgId, kind: 'app' })
        .catch(() => [])) ?? []
    )
      .filter((i) => i.enabled)
      .map((i) => i.slug),
  );
  const actions: ActionInfo[] = Object.entries(BUILTIN_ACTIONS).map(([name, a]) => ({
    name,
    app: 'hive',
    description: a.description,
    installed: true,
    params: { type: 'object', properties: Object.fromEntries(a.params.map((p) => [p, {}])) },
  }));
  if (ctx.plugins.available().length === 0) await ctx.plugins.scan().catch(() => []);
  const seen = new Set<string>();
  for (const info of ctx.plugins.available()) {
    if (info.manifest.kind !== 'app' || seen.has(info.slug)) continue;
    seen.add(info.slug);
    const names = info.manifest.app.actions;
    let defs: Record<string, { description: string; inputSchema: z.ZodType }> = {};
    try {
      defs = ((await ctx.plugins.getApp(info.slug)).actions ?? {}) as typeof defs;
    } catch (err) {
      ctx.log.debug({ err, plugin: info.slug }, 'cannot load app plugin for action catalog');
    }
    for (const name of new Set([...names, ...Object.keys(defs)])) {
      const def = defs[name];
      let params: unknown = null;
      if (def) {
        try {
          params = z.toJSONSchema(def.inputSchema, { unrepresentable: 'any', io: 'input' });
        } catch {
          params = null;
        }
      }
      actions.push({ name, app: info.slug, description: def?.description ?? name, installed: installedApps.has(info.slug), params });
    }
  }
  const remoteAgents = (
    (await ctx.services
      .optional('a2a')
      ?.mentionables(orgId)
      .catch(() => [])) ?? []
  ).map((r) => ({ id: r.id, slug: r.slug, name: r.name, description: r.description }));
  return { agents, members, actions, remoteAgents };
}
