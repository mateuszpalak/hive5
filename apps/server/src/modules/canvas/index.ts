import type { ModuleContext } from '../../sdk.ts';

/**
 * Channel document — canvas (PLAN §15.1 p.11). Skeleton created by the v3 groundwork so the canvas
 * workstream does not have to touch registries: the module is auto-discovered and mounted under
 * /api/canvas. Contracts: packages/contracts/src/canvas.ts (`CanvasService`, `canvasSetBodySchema`,
 * `CANVAS_CONFLICT_CODE`); migrations: 890–899 (`NNN_canvas_<opis>.sql`); preview feature id:
 * `channel-canvas` (check with `ctx.services.features.isEnabled`).
 */
export async function register(ctx: ModuleContext): Promise<void> {
  ctx.log.debug('canvas module registered (skeleton)');
}
