import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { registerRoutes } from './routes.ts';
import { createCanvasService } from './service.ts';

export const manifest = { id: 'canvas', optional: true, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  const canvas = createCanvasService(ctx);
  ctx.services.provide('canvas', canvas);
  registerRoutes(ctx, canvas);
}
