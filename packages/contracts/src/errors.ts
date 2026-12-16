export function errorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  return String(err);
}

export function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(errorMessage(err));
}

export function optionalErrorMessage(err: unknown): string | undefined {
  return err === null || err === undefined ? undefined : errorMessage(err);
}
