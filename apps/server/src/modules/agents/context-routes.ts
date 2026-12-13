import type { ModuleContext } from '../../sdk.ts';
import { registerActionProposalRoutes } from './action-proposals.ts';
import { registerRunShareRoutes } from './run-shares.ts';
import { registerSetupStatusRoute } from './setup-status.ts';

export function registerContextOnlyRoutes(ctx: ModuleContext): void {
  registerRunShareRoutes(ctx);
  registerSetupStatusRoute(ctx);
  registerActionProposalRoutes(ctx);
}
