import type { Logger } from './logger.ts';
import { BlockedRequestError } from './net-guard.ts';

const statusOf = (err: unknown): number | null => (err instanceof Error && 'status' in err && typeof err.status === 'number' ? err.status : null);

export function connectionTestFailed(err: unknown, log: Logger, fields: { slug: string; orgId: string }): { ok: false; message: string } {
  log.warn({ err, ...fields }, 'app connection test failed');
  if (err instanceof BlockedRequestError) return { ok: false, message: `The connection test failed: ${err.message}.` };
  const status = statusOf(err);
  return {
    ok: false,
    message:
      status === null ? 'The connection test failed: the service could not be reached or gave an unexpected answer.' : `The connection test failed: the service answered with HTTP status ${status}.`,
  };
}
