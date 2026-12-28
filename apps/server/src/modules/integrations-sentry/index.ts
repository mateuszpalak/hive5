import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { createSentryMapping, MODULE_ID } from './mapping.ts';
import { createSentryService } from './service.ts';

export const manifest = { id: MODULE_ID, optional: true, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  ctx.services.provide('sentry', createSentryService(ctx));
  let unregister: (() => void) | undefined;
  ctx.onReady(() => {
    unregister = ctx.services.optional('apps')?.registerAppMapping(createSentryMapping(ctx));
  });
  ctx.onClose(() => {
    unregister?.();
  });
}
