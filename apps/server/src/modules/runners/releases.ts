import semver from 'semver';

export const CORE_RELEASE_URL = 'https://hive5.run/download/core/LATEST';
const REFRESH_EVERY_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 10_000;
const RELEASE_NAME = /^(\d{1,4}\.\d{1,4}\.\d{1,6})(-[0-9A-Za-z][0-9A-Za-z.]{0,39})?$/;

export interface CoreReleases {
  newest(): string | null;
  refresh(): Promise<void>;
  watch(onChecked: () => void): void;
  close(): void;
}

export function newerVersion(newest: string | null, installed: string | null | undefined): string | null {
  const current = semver.valid(installed ?? null);
  return newest && current && semver.gt(newest, current) ? newest : null;
}

export function createCoreReleases(opts: { url: string; log: { warn(o: object, m: string): void }; fetchImpl?: typeof fetch }): CoreReleases {
  let version: string | null = null;
  let timer: NodeJS.Timeout | null = null;

  async function refresh(): Promise<void> {
    if (!opts.url) return;
    try {
      const res = await (opts.fetchImpl ?? fetch)(opts.url, { redirect: 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      const name = res.ok ? RELEASE_NAME.exec((await res.text()).trim()) : null;
      if (name) version = name[1]!;
      else opts.log.warn({ status: res.status }, 'the newest hive5-core release is unknown');
    } catch (err) {
      opts.log.warn({ err }, 'reading the newest hive5-core release failed');
    }
  }

  return {
    newest: () => version,
    refresh,
    watch(onChecked) {
      if (!opts.url) return;
      const check = () => void refresh().then(onChecked);
      check();
      timer = setInterval(check, REFRESH_EVERY_MS);
      timer.unref();
    },
    close() {
      if (timer) clearInterval(timer);
    },
  };
}
