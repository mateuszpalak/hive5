import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { createGithubMapping } from './mapping.ts';
import { createGithubService, MODULE_ID } from './service.ts';

export const manifest = { id: MODULE_ID, optional: true, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  ctx.services.provide('github', createGithubService(ctx));
  let unregister: (() => void) | undefined;
  ctx.onReady(() => {
    unregister = ctx.services.optional('automations')?.registerAppMapping(createGithubMapping(ctx));
  });
  ctx.onClose(() => {
    unregister?.();
  });
}
