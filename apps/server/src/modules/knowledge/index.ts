import { readFileSync } from 'node:fs';
import type { ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { knowledgeDashboard } from './dashboard.ts';
import { registerMcp } from './mcp.ts';
import { registerRoutes } from './routes/index.ts';
import { createKnowledgeService } from './service.ts';
import { createSemanticIndex } from './semantic/index.ts';
import { knowledgeSettings, type KnowledgeContext } from './settings.ts';

export const manifest = { id: 'knowledge', optional: true, requires: [], settings: knowledgeSettings } satisfies ModuleManifestInput;

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

export async function register(ctx: KnowledgeContext): Promise<void> {
  const semantic = createSemanticIndex(ctx);
  const knowledge = createKnowledgeService(ctx, semantic);
  ctx.services.provide('knowledge', knowledge);

  registerRoutes(ctx, knowledge, semantic);
  registerMcp(ctx, knowledge, packageVersion());

  const resync = async ({ orgId, kind }: { orgId: string; kind: string }) => {
    if (kind === 'guideline') await knowledge.syncGuidelines(orgId);
  };
  ctx.bus.on('marketplace.installed', ({ installation }) => resync(installation));
  ctx.bus.on('marketplace.updated', ({ installation }) => resync(installation));
  ctx.bus.on('marketplace.uninstalled', (p) => resync(p));

  ctx.bus.on('knowledge.doc.changed', () => semantic.wake());
  ctx.bus.on('knowledge.memory.changed', () => semantic.wake());
  ctx.onReady(() => semantic.start());
  ctx.onReady(() => knowledge.code.start());
  ctx.bus.on('project.repos.updated', ({ projectId }) => knowledge.code.onProjectReposChanged(projectId));
  ctx.bus.on('integration.event', async ({ orgId, app, event, payload }) => {
    const pr = payload['pull_request'] as { merged?: unknown } | undefined;
    if (app !== 'github' || event !== 'pull_request.closed' || !pr?.merged) return;
    await knowledge.code.refreshForGithubRepo(orgId, typeof payload['repo'] === 'string' ? payload['repo'] : null);
  });
  ctx.onClose(() => knowledge.code.stop());
  ctx.onProjectDelete(async (tx, project) => {
    await tx`DELETE FROM knowledge_docs WHERE project_id = ${project.id}`;
    await tx`DELETE FROM knowledge_project_settings WHERE project_id = ${project.id}`;
    await tx`DELETE FROM knowledge_code_repos WHERE project_id = ${project.id}`;
    return () => knowledge.code.pruneMirrors();
  });
  ctx.onReady(() => ctx.services.optional('dashboard')?.register(knowledgeDashboard(ctx.db)));
  ctx.onClose(() => semantic.stop());

  ctx.onReady(async () => {
    if (!ctx.services.has('marketplace')) return;
    const orgs = await ctx.db<{ id: string }[]>`SELECT id FROM orgs`;
    for (const org of orgs) await knowledge.syncGuidelines(org.id);
  });
}
