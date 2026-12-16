export const APP_FETCH_TIMEOUT_MS = 30_000;

export function appFetch(fetchImpl: typeof fetch, timeoutMs = APP_FETCH_TIMEOUT_MS): typeof fetch {
  return (input, init) => fetchImpl(input, init?.signal ? init : { ...init, signal: AbortSignal.timeout(timeoutMs) });
}
