import { readFileSync } from 'node:fs';
import type { ModuleContext } from '../../sdk.ts';
import './types.ts';
import { knowledgeDashboard } from './dashboard.ts';
import { registerMcp } from './mcp.ts';
import { registerRoutes } from './routes.ts';
import { createKnowledgeService } from './service.ts';
import { createSemanticIndex } from './semantic/index.ts';

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Knowledge module — PLAN §10 ("second brain"): docs, versions, links, memories, guidelines, MCP, semantic search, code index. */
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
  // Code index: per-project opt-in sync of the connected repository (schedule + on demand).
  ctx.onReady(() => knowledge.code.start());
  ctx.bus.on('project.updated', ({ project }) => {
    // repository / branch may have changed — the sync compares sources and re-indexes if needed
    void knowledge.code.loadRow(project.id).then((row) => row?.enabled && knowledge.code.requestSync(project.id));
  });
  // A merged pull request moves the default branch: refresh the projects of that repository.
  ctx.bus.on('integration.event', async ({ orgId, app, event, payload }) => {
    const pr = payload['pull_request'] as { merged?: unknown } | undefined;
    if (app !== 'github' || event !== 'pull_request.closed' || !pr?.merged) return;
    await knowledge.code.refreshForGithubRepo(orgId, typeof payload['repo'] === 'string' ? payload['repo'] : null);
  });
  ctx.onClose(() => knowledge.code.stop());
  ctx.onReady(() => ctx.services.optional('dashboard')?.register(knowledgeDashboard(ctx.db)));
  ctx.onClose(() => semantic.stop());

  ctx.onReady(async () => {
    if (!ctx.services.has('marketplace')) return;
    const orgs = await ctx.db<{ id: string }[]>`SELECT id FROM orgs`;
    for (const org of orgs) await knowledge.syncGuidelines(org.id);
  });
}
