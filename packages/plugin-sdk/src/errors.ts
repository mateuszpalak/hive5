export const PROVIDER_ERROR_CODES = [
  'limits_unavailable',
  'cli_missing',
  'no_link',
  'bad_code',
  'not_waiting',
  'expired',
  'refused',
  'not_saved',
  'start_failed',
  'no_login',
  'not_confirmed',
  'failed',
] as const;

export type ProviderErrorCode = (typeof PROVIDER_ERROR_CODES)[number];

export class ProviderError extends Error {
  override name = 'ProviderError';
  readonly code: ProviderErrorCode;
  constructor(code: ProviderErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const ABSOLUTE_PATH_RE = /(^|[\s'"(=:,])(?:\/(?:[\w.@+-]+\/)*[\w.@+-]+\/?|[A-Za-z]:\\(?:[\w.@+ -]+\\)*[\w.@+-]*)/g;

export function withoutAbsolutePaths(text: string): string {
  return text.replace(ABSOLUTE_PATH_RE, (_match, lead: string) => `${lead}<path>`);
}

export function redactSecrets(text: string): string {
  return text
    .replace(/(?:sk-|sess-|eyJ)[A-Za-z0-9._-]{12,}/g, '[hidden]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [hidden]')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[e-mail]');
}

export function safeErrorText(err: unknown, maxChars: number): string {
  return withoutAbsolutePaths(redactSecrets(err instanceof Error ? err.message : String(err))).slice(0, maxChars);
}
