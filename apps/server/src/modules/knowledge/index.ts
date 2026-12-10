import { readFileSync } from 'node:fs';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { knowledgeDashboard } from './dashboard.ts';
import { registerMcp } from './mcp.ts';
import { registerRoutes } from './routes.ts';
import { createKnowledgeService } from './service.ts';
import { createSemanticIndex } from './semantic/index.ts';

/** D86: optional, an org admin or owner may switch it off (data kept, migrations still run) */
export const manifest = { id: 'knowledge', optional: true, requires: [] } satisfies ModuleManifestInput;

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Knowledge module, PLAN §10 ("second brain"): docs, versions, links, memories, guidelines, MCP, semantic search, code index. */
export async function register(ctx: ModuleContext): Promise<void> {
  const semantic = createSemanticIndex(ctx);
  const knowledge = createKnowledgeService(ctx, semantic);
  ctx.services.provide('knowledge', knowledge);

  registerRoutes(ctx, knowledge, semantic);
  registerMcp(ctx, knowledge, packageVersion());

  // Installed marketplace guidelines are materialized as read-only org guideline docs.
  const resync = async ({ orgId, kind }: { orgId: string; kind: string }) => {
    if (kind === 'guideline') await knowledge.syncGuidelines(orgId);
  };
  ctx.bus.on('marketplace.installed', ({ installation }) => resync(installation));
  ctx.bus.on('marketplace.updated', ({ installation }) => resync(installation));
  ctx.bus.on('marketplace.uninstalled', (p) => resync(p));

  // Semantic index: re-embed edited docs/memories in the background (the indexer itself finds
  // what is stale, the events only wake it up).
  ctx.bus.on('knowledge.doc.changed', () => semantic.wake());
  ctx.bus.on('knowledge.memory.changed', () => semantic.wake());
  ctx.onReady(() => semantic.start());
  // Code index: per-repository opt-in sync (PLQ-454, D36), on a schedule and on demand.
  ctx.onReady(() => knowledge.code.start());
  // repositories added / edited / removed: new rows (primary on by default), re-check the source,
  // remove mirrors of deleted repositories
  ctx.bus.on('project.repos.updated', ({ projectId }) => knowledge.code.onProjectReposChanged(projectId));
  // A merged pull request moves the default branch: refresh the repositories with that GitHub name.
  ctx.bus.on('integration.event', async ({ orgId, app, event, payload }) => {
    const pr = payload['pull_request'] as { merged?: unknown } | undefined;
    if (app !== 'github' || event !== 'pull_request.closed' || !pr?.merged) return;
    await knowledge.code.refreshForGithubRepo(orgId, typeof payload['repo'] === 'string' ? payload['repo'] : null);
  });
  ctx.onClose(() => knowledge.code.stop());
  // PLQ-631 (D89): deleting an archived project removes its documents (versions, links and vectors
  // go with them), its rules switches and its code index; the mirrors on disk after the commit.
  // Memories stay: their project is only a note of where they came from.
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
