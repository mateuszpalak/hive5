import { join } from 'node:path';
import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';
import { createManifestSource, pickUpdate } from './updates.ts';

/**
 * Desktop module: the Tauri updater endpoint (PLAN §1/§12). Public on purpose — the updater
 * requests carry no session; artifacts are verified by the app with the signer public key.
 *
 *   GET /api/desktop/updates/:target/:arch/:currentVersion → 200 manifest | 204 no update
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const source = createManifestSource({
    url: ctx.config.desktopUpdateManifestUrl,
    file: join(ctx.config.dataDir, 'desktop', 'latest.json'),
    log: ctx.log,
  });
  const params = z.object({
    target: z.enum(['linux', 'darwin', 'windows']),
    arch: z.enum(['x86_64', 'aarch64', 'i686', 'armv7']),
    currentVersion: z.string().max(64),
  });

  ctx.app.get('/updates/:target/:arch/:currentVersion', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.status(204).send();
    const manifest = await source.get();
    const update = manifest ? pickUpdate(manifest, parsed.data.target, parsed.data.arch, parsed.data.currentVersion) : null;
    if (!update) return reply.status(204).send();
    return update;
  });
}
