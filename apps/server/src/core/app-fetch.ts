export const APP_FETCH_TIMEOUT_MS = 30_000;

export function appFetch(fetchImpl: typeof fetch, timeoutMs = APP_FETCH_TIMEOUT_MS): typeof fetch {
  return (input, init) => {
    const perRequest = AbortSignal.timeout(timeoutMs);
    return fetchImpl(input, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, perRequest]) : perRequest });
  };
}
