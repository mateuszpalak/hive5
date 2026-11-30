/**
 * Worker entry for hive5.run. It runs only for `/video/*` and `/download/*` (`run_worker_first` in
 * wrangler.toml); every other path is served by Workers Static Assets without invoking this script.
 */
import { DOWNLOAD_PREFIX, serveDownload, type DownloadBucket } from './downloads.ts';
import { serveWithRanges, type AssetFetcher } from './range.ts';

type Env = { ASSETS: AssetFetcher; DOWNLOADS: DownloadBucket };

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname.startsWith(DOWNLOAD_PREFIX)) return serveDownload(request, env.DOWNLOADS);
    return serveWithRanges(request, env.ASSETS);
  },
};
