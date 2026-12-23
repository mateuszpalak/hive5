import { guardedFetch } from './net-guard.ts';

export const APP_FETCH_TIMEOUT_MS = 30_000;
const MAX_APP_RESPONSE_BYTES = 64 * 1024 * 1024;

export function appFetch(fetchImpl: typeof fetch, timeoutMs = APP_FETCH_TIMEOUT_MS): typeof fetch {
  return (input, init) => {
    const perRequest = AbortSignal.timeout(timeoutMs);
    return fetchImpl(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, perRequest]) : perRequest });
  };
}

export function integrationFetch(allowedPrivateHosts: readonly string[]): typeof fetch {
  return guardedFetch({
    allowedPrivateHosts,
    allowlistVariable: 'HIVE_INTEGRATIONS_ALLOWED_PRIVATE_HOSTS',
    requireHttps: true,
    peer: 'The integration server',
    maxResponseBytes: MAX_APP_RESPONSE_BYTES,
  });
}
