import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { registerReadinessRoutes } from './routes.ts';

export const manifest = { id: 'readiness', optional: false, requires: [] } satisfies ModuleManifestInput;

export function register(ctx: ModuleContext): void {
  registerReadinessRoutes(ctx);
}
