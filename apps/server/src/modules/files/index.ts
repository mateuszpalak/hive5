import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { Files } from './service.ts';
import { filesLimitsFromEnv } from './config.ts';
import './types.ts';

/** D86: core module, always on (chat attachments) */
export const manifest = { id: 'files', optional: false, requires: [] } satisfies ModuleManifestInput;

const TMP_SWEEP_MS = 3600_000;

/**
 * Files module: blob storage for uploads (`<HIVE_DATA_DIR>/files`), MIME sniffing, thumbnails,
 * signed URLs and agent run input. Provides the `files` service; HTTP endpoints for chat
 * attachments live in the chat module (it owns the records and the permissions).
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const files = new Files(ctx, { root: ctx.dataDir, secret: ctx.config.sessionSecret, limits: filesLimitsFromEnv(ctx.config.moduleEnv) });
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
