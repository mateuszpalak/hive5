import { DOWNLOAD_PREFIX, serveDownload, type DownloadBucket } from './downloads.ts';
import { serveWithRanges, type AssetFetcher } from './range.ts';

type Env = { ASSETS: AssetFetcher; DOWNLOADS: DownloadBucket };

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname.startsWith(DOWNLOAD_PREFIX)) return serveDownload(request, env.DOWNLOADS);
    return serveWithRanges(request, env.ASSETS);
  },
};
