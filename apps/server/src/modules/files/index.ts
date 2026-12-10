import type { ModuleManifestInput } from '../../sdk.ts';
import { Files } from './service.ts';
import './types.ts';
import { filesSettings, type FilesContext } from './settings.ts';

export const manifest = { id: 'files', optional: false, requires: [], settings: filesSettings } satisfies ModuleManifestInput;

const TMP_SWEEP_MS = 3600_000;

export async function register(ctx: FilesContext): Promise<void> {
  const files = new Files(ctx, { root: ctx.dataDir, secret: ctx.config.sessionSecret, limits: ctx.settings.limits });
  ctx.services.provide('files', files);

  ctx.app.get('/limits', { preHandler: ctx.auth.requireUser }, async () => ({ limits: files.limits() }));

  let timer: NodeJS.Timeout | null = null;
  ctx.onReady(async () => {
    const sweep = () => void files.store.cleanTmp().catch((err) => ctx.log.warn({ err }, 'tmp sweep failed'));
    sweep();
    timer = setInterval(sweep, TMP_SWEEP_MS);
    timer.unref();
  });
  ctx.onClose(async () => {
    if (timer) clearInterval(timer);
  });
}
