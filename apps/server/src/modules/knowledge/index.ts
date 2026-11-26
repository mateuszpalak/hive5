import { readFileSync } from 'node:fs';
import type { ModuleContext } from '../../sdk.ts';
import './types.ts';
import { registerMcp } from './mcp.ts';
import { registerRoutes } from './routes.ts';
import { createKnowledgeService } from './service.ts';

function packageVersion(): string {
  try {
    const pkg = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version?: string };
    return pkg.version ?? '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Knowledge module — PLAN §10 ("second brain"): docs, versions, links, memories, guidelines, MCP. */
export async function register(ctx: ModuleContext): Promise<void> {
  const knowledge = createKnowledgeService(ctx);
  ctx.services.provide('knowledge', knowledge);

  registerRoutes(ctx, knowledge);
  registerMcp(ctx, knowledge, packageVersion());

  // Installed marketplace guidelines are materialized as read-only org guideline docs.
  const resync = async ({ orgId, kind }: { orgId: string; kind: string }) => {
    if (kind === 'guideline') await knowledge.syncGuidelines(orgId);
  };
  ctx.bus.on('marketplace.installed', ({ installation }) => resync(installation));
  ctx.bus.on('marketplace.updated', ({ installation }) => resync(installation));
  ctx.bus.on('marketplace.uninstalled', (p) => resync(p));

  ctx.onReady(async () => {
    if (!ctx.services.has('marketplace')) return;
    const orgs = await ctx.db<{ id: string }[]>`SELECT id FROM orgs`;
    for (const org of orgs) await knowledge.syncGuidelines(org.id);
  });
}
