import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { createSentryMapping, MODULE_ID } from './mapping.ts';

export const manifest = { id: MODULE_ID, optional: true, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  let unregister: (() => void) | undefined;
  ctx.onReady(() => {
    unregister = ctx.services.optional('automations')?.registerAppMapping(createSentryMapping(ctx));
  });
  ctx.onClose(() => {
    unregister?.();
  });
}
