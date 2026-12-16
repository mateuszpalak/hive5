import { join } from 'node:path';
import { z } from 'zod';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { createManifestSource, newerUpdate, pickUpdate, previewManifestUrl, UPDATE_CHANNELS } from './updates.ts';
import { parseRequest } from '../../sdk.ts';

export const manifest = { id: 'desktop', optional: false, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  const source = createManifestSource({
    url: ctx.config.desktopUpdateManifestUrl,
    file: join(ctx.config.dataDir, 'desktop', 'latest.json'),
    log: ctx.log,
  });
  const preview = createManifestSource({
    url: ctx.config.desktopUpdatePreviewManifestUrl || previewManifestUrl(ctx.config.desktopUpdateManifestUrl),
    file: join(ctx.config.dataDir, 'desktop', 'latest-preview.json'),
    log: ctx.log,
  });
  const query = z.object({ channel: z.enum(UPDATE_CHANNELS).catch('stable').default('stable') });
  const params = z.object({
    target: z.enum(['linux', 'darwin', 'windows']),
    arch: z.enum(['x86_64', 'aarch64', 'i686', 'armv7']),
    currentVersion: z.string().max(64),
  });

  ctx.app.get('/updates/:target/:arch/:currentVersion', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req, reply) => {
    const parsed = params.safeParse(req.params);
    if (!parsed.success) return reply.status(204).send();
    const { target, arch, currentVersion } = parsed.data;
    const { channel } = parseRequest(query, req.query ?? {});
    const pick = async (s: typeof source) => {
      const manifest = await s.get();
      return manifest ? pickUpdate(manifest, target, arch, currentVersion) : null;
    };
    const stable = await pick(source);
    const update = channel === 'preview' ? newerUpdate(await pick(preview), stable) : stable;
    if (!update) return reply.status(204).send();
    return update;
  });
}
