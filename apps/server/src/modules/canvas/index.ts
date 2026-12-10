import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { registerRoutes } from './routes.ts';
import { createCanvasService } from './service.ts';

/** D86: optional, an org admin or owner may switch it off (data kept, migrations still run) */
export const manifest = { id: 'canvas', optional: true, requires: [] } satisfies ModuleManifestInput;

/**
 * Channel document, the canvas (PLAN §15.1 p.11): one markdown document per channel with a revision
 * history and restore, optimistic concurrency (`expectedRevision` → 409 `canvas_conflict`), live
 * updates (`canvas.updated` to the channel audience), agent tools (`canvas_get`, `canvas_set`,
 * `canvas_append` via `services.canvas.agentTools`) and "Publish to knowledge".
 * PLQ-640 (D86): the module switch gates the API, the agent tools and the MCP tools; the preview flag
 * `channel-canvas` no longer gates the server (migration 893 carried an org's "off" over once).
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const canvas = createCanvasService(ctx);
  ctx.services.provide('canvas', canvas);
  registerRoutes(ctx, canvas);
}
