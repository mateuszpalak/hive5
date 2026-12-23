export function hiddenMarker(idempotencyKey: string): string {
  return `<!-- hive:${idempotencyKey} -->`;
}

export function hasMarker(body: string | null | undefined, idempotencyKey: string): boolean {
  return typeof body === 'string' && body.includes(hiddenMarker(idempotencyKey));
}

export function withMarker(body: string, idempotencyKey: string | undefined): string {
  if (!idempotencyKey) return body;
  if (hasMarker(body, idempotencyKey)) return body;
  return `${body.replace(/\s+$/, '')}\n\n${hiddenMarker(idempotencyKey)}`;
}
