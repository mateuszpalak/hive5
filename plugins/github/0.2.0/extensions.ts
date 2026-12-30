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

const HIVE_SIGNATURE = /<!-- hive:[^\n>]{1,300} -->\s*$/;
const AGENT_TOOL_KEY = 'agent-tool';

export function signedByAgent(body: string): string {
  if (isHiveAuthored(body)) return body;
  return body.trim() ? withMarker(body, AGENT_TOOL_KEY) : hiddenMarker(AGENT_TOOL_KEY);
}

export function isHiveAuthored(body: string | null | undefined): boolean {
  return typeof body === 'string' && HIVE_SIGNATURE.test(body);
}
