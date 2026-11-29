/**
 * Worker entry for hive5.run. It runs only for `/video/*` (`run_worker_first` in wrangler.toml);
 * every other path is served by Workers Static Assets without invoking this script.
 */
import { serveWithRanges, type AssetFetcher } from './range.ts';

type Env = { ASSETS: AssetFetcher };

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return serveWithRanges(request, env.ASSETS);
  },
};
