import { DOWNLOAD_PREFIX, serveDownload } from './downloads.ts';
import { serveWithRanges, type AssetFetcher } from './range.ts';

type Env = { ASSETS: AssetFetcher };

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    if (new URL(request.url).pathname.startsWith(DOWNLOAD_PREFIX)) return serveDownload(request, (input, init) => fetch(input, init));
    return serveWithRanges(request, env.ASSETS);
  },
};
