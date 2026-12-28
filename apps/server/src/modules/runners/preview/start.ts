import type { PreviewRefusal } from '@hive/contracts';
import type { RunnersRuntime } from '../runtime.ts';
import type { RunnersContext } from '../settings.ts';
import { PreviewAddress } from './address.ts';
import { PreviewGateway } from './gateway.ts';
import { Previews } from './previews.ts';

export interface PreviewSetup {
  previews: Previews;
  missing: Extract<PreviewRefusal, 'not_configured' | 'unsafe_address'> | null;
}

export function safePreviewAddress(value: string, hiveUrls: string[]): PreviewAddress | null {
  const address = PreviewAddress.parse(value);
  const hosts = hiveUrls.filter((url) => URL.canParse(url)).map((url) => new URL(url).hostname);
  return address && !hosts.some((host) => address.sharesSiteWith(host)) ? address : null;
}

export function startPreviews(ctx: RunnersContext, rt: RunnersRuntime): PreviewSetup {
  const { previewUrl } = ctx.settings;
  const address = previewUrl ? safePreviewAddress(previewUrl, [ctx.config.baseUrl, ...ctx.config.corsOrigins]) : null;
  if (previewUrl && !address) {
    ctx.log.error('HIVE_PREVIEW_URL is not used and previews stay off: it must be https://*.<domain> on another registrable domain than Hive5, or http://*.localhost:<port> on this machine');
  }
  const previews = new Previews(rt, address);
  if (address) ctx.hostGate.claim(new PreviewGateway(previews, address, ctx.log));
  ctx.bus.on('agent.run.finished', ({ runId }) => previews.endOfRun(runId));
  ctx.onClose(async () => previews.shutdown());
  return { previews, missing: address ? null : previewUrl ? 'unsafe_address' : 'not_configured' };
}
